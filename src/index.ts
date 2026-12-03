/**
 * @fileoverview magpie-provider-litellm: Magpie 原生 LiteLLM Provider 外掛
 * 遵循 Magpie Plugin 規範（相容 OpenCode v1 + Magpie 擴充 hooks），
 * 支援原生協定路由、動態模型探索、用量預算監控與雙重認證標頭補全。
 */

import { copyHeadersWithoutStaleBody, readBoundedText } from "./bounded-body.js";
import { queryLiteLLMBudget } from "./budget.js";
import { discoverModels } from "./discovery.js";
import { loadCatalog } from "./limits.js";
import { localeFromMagpie } from "./locale.js";
import { DEFAULT_BASE_URL, getApiBase, getManagementBase, resolveConnection } from "./protocol.js";
import { enrichRateLimitResponse } from "./rate-limit.js";
import { classifyUnauthorized, SIGN_IN_HEADER, signInStateFor } from "./sign-in.js";
import { type MagpieStoredAuth, type MagpieUsageResponse, ModelProtocolPackage, REQUEST_TIMEOUT_MS } from "./types.js";

export const PROVIDER_ID = "litellm";
const CATALOG_CACHE_PATH = `${process.env.HOME ?? "."}/.cache/magpie-provider-litellm/models-dev.json`;

/** 不必擔心明文傳輸的主機名稱：走 loopback，流量不離開本機 */
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1"]);

/** 允許傳入的 scheme：LiteLLM 端點只會被當成 http(s) 端點呼叫 */
const ALLOWED_SCHEMES = new Set(["http:", "https:"]);

/**
 * 判斷主機位址是否走本機迴路（流量不離開這台機器）。
 * URL 的 hostname 對 IPv6 會保留方括號，這裡一併去掉。
 * @private
 */
function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase());
}

/**
 * 驗證登入時填寫的 Base URL。
 * 留空仍允許（沿用本機預設值），但會回傳提示，讓使用者知道實際會連到哪裡。
 * 非 loopback 主機搭配 http: 時回傳警告：API key 會以明文傳輸。
 * 回傳 undefined 代表通過且無提醒。
 * @private
 */
function validateBaseURL(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return `Left empty, this connects to ${DEFAULT_BASE_URL} on this machine. Enter a URL if your LiteLLM proxy is hosted elsewhere.`;
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return `Enter a valid URL, for example ${DEFAULT_BASE_URL}`;
  }

  if (!ALLOWED_SCHEMES.has(url.protocol)) {
    return `Enter an http:// or https:// URL, for example ${DEFAULT_BASE_URL}`;
  }

  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    return `Warning: plain http:// to a remote host sends your API key unencrypted. Use https:// for ${url.hostname}.`;
  }

  return undefined;
}

/**
 * 取出請求的 URL 字串，支援 Request、URL 與字串三種輸入
 * @private
 */
function requestUrl(input: RequestInfo | URL): string {
  if (input instanceof Request) return input.url;
  if (input instanceof URL) return input.href;
  return input;
}

/**
 * 判斷 URL 的路徑是否含 messages 片段（/v1/messages、/v1/messages/count_tokens），以路徑段比對而非子字串。
 * 無法解析的 URL 視為非 Messages 端點。
 * @private
 */
function isAnthropicMessagesUrl(url: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  return pathname.split("/").includes("messages");
}

/**
 * 為 401 回應加上 X-Magpie-Sign-In：只有確認的 key 失效才標 expired，其餘 kept，避免健康帳號被誤標。
 * 內文只做有界讀取，原回應 body 保持可讀，回傳的 Response 內容與狀態不變。
 * @private
 */
async function withSignInState(res: Response): Promise<Response> {
  const state = signInStateFor(classifyUnauthorized(await readBoundedText(res)));
  const headers = copyHeadersWithoutStaleBody(res.headers);
  headers.set(SIGN_IN_HEADER, state);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * Magpie LiteLLM 外掛主函式
 */
export const LitellmPlugin = async () => ({
  /**
   * 宣告 Provider 基礎屬性。不宣告任何預設模型：模型一律來自探索，未登入或探索尚未成功時就是 0 個模型。
   * 預設模型不一定存在於使用者的 proxy，發往不存在的模型只會失敗。
   */
  config: async (cfg: any) => {
    cfg.provider ??= {};
    cfg.provider[PROVIDER_ID] ??= {
      name: "LiteLLM",
      npm: ModelProtocolPackage.OPENAI_COMPATIBLE,
      api: "http://127.0.0.1:4000/v1",
      // Magpie 只在供應商啟用決策 API 時採用模型的 decides 標記。
      decide: true,
    };
  },

  /**
   * 帳號登入、請求攔截與額度追蹤
   */
  auth: {
    provider: PROVIDER_ID,
    methods: [
      {
        type: "api",
        label: "LiteLLM API Key",
        placeholder: "sk-...",
        prompts: [
          {
            type: "text",
            key: "baseURL",
            message: "LiteLLM Base URL",
            placeholder: DEFAULT_BASE_URL,
            validate: validateBaseURL,
          },
        ],
        // 不宣告 authorize 函式：
        // 依據 Magpie 規範，Magpie 會將 prompts 回答存入 metadata，
        // 並將使用者在原生輸入框填寫的密鑰存入 key ({ type: "api", key, metadata: { baseURL } })
      },
    ],

    /**
     * 每次請求的載入器：處理 BaseURL 與多協定 Header 補全
     */
    async loader(getAuth: () => Promise<MagpieStoredAuth | undefined>) {
      const auth = await getAuth();
      if (!auth) return {};

      const connection = resolveConnection(auth);
      const apiKey = connection.apiKey;

      return {
        baseURL: getApiBase(connection.baseURL),
        apiKey,
        async fetch(input: RequestInfo | URL, init?: RequestInit) {
          // Request 的標頭先保留，init 的標頭疊在上面，再補上認證與來源標頭
          const headers = new Headers(input instanceof Request ? input.headers : undefined);
          new Headers(init?.headers).forEach((value, name) => headers.set(name, value));

          if (apiKey) {
            headers.set("authorization", `Bearer ${apiKey}`);
            headers.set("x-api-key", apiKey);
          }
          headers.set("x-litellm-source", "magpie");

          if (isAnthropicMessagesUrl(requestUrl(input)) && !headers.has("anthropic-version")) {
            headers.set("anthropic-version", "2023-06-01");
          }

          const res = await fetch(input, { ...init, headers });
          if (res.status === 401) return withSignInState(res);
          return enrichRateLimitResponse(res);
        },
      };
    },

    /**
     * Magpie 專屬用量與預算監控（支援 Key -> User 多層級探索與進度視窗）
    /**
     * Magpie 專屬用量與預算監控（支援 Key -> User 多層級探索與進度視窗）
     * 第三個參數是 Magpie 未來可能傳入的 locale 線索；目前不傳，此時由 MAGPIE_LANG／LANG 決定（見 locale.ts）
     */
    async usage(
      getAuth: () => Promise<MagpieStoredAuth | undefined>,
      provider?: unknown,
      magpie?: unknown,
    ): Promise<MagpieUsageResponse> {
      const auth = await getAuth();
      if (!auth?.key) return { windows: [] };

      const { baseURL, apiKey } = resolveConnection(auth);
      const magpieLocale = localeFromMagpie(magpie) ?? localeFromMagpie(provider);
      return queryLiteLLMBudget(baseURL, apiKey, AbortSignal.timeout(REQUEST_TIMEOUT_MS), { magpieLocale });
    },
  },

  /**
   * 5. 動態模型探索 (Model Discovery)：/model/info → /v1/models 階梯與組裝見 discovery.ts
   */
  provider: {
    id: PROVIDER_ID,
    async models(provider: any, { auth }: { auth?: MagpieStoredAuth } = {}) {
      if (!auth?.key) return provider.models;

      const { baseURL, apiKey } = resolveConnection(auth);
      // 401 且確認 key 失效時 discoverModels 丟出 signIn: "expired"，讓 Magpie 標記帳號需重新登入（清單沿用既有）
      const discovered = await discoverModels({
        rootUrl: getManagementBase(baseURL),
        apiBase: getApiBase(baseURL),
        apiKey,
        loadExternal: () => loadCatalog(CATALOG_CACHE_PATH),
      });
      // 兩階都不可用（傳輸失敗、損毀回應）時保留 Magpie 既有的清單
      return discovered ?? provider.models;
    },
  },

  /**
   * 6. 工作階段追蹤注入
   */
  "chat.headers": async (input: any, output: any) => {
    if (input.model?.providerID === PROVIDER_ID && input.sessionID) {
      output.headers["x-litellm-session-id"] = input.sessionID;
    }
  },
});

export default LitellmPlugin;
