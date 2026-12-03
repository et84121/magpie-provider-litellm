/**
 * @fileoverview 測試 Magpie 外掛生命週期 Hooks 與 Header 注入行為
 */

import { describe, expect, it } from "bun:test";
import { LitellmPlugin, PROVIDER_ID } from "../src/index.js";
import { DEFAULT_BASE_URL } from "../src/protocol.js";
import { ModelProtocolPackage } from "../src/types.js";

/** 取出 baseURL 這個 prompt 的驗證函式，與 Magpie 登入流程呼叫的是同一個 */
async function baseURLValidate(): Promise<(value: string) => string | undefined> {
  const plugin = await LitellmPlugin();
  const prompt = plugin.auth.methods[0].prompts.find((p) => p.key === "baseURL");
  if (!prompt?.validate) throw new Error("baseURL prompt has no validate");
  return prompt.validate;
}

describe("LitellmPlugin / config", () => {
  it("宣告 Provider 但不宣告任何預設模型：未登入時就是 0 個模型", async () => {
    const plugin = await LitellmPlugin();
    const configObj: any = {};
    await plugin.config(configObj);

    const declared = configObj.provider[PROVIDER_ID];
    expect(declared.name).toBe("LiteLLM");
    expect(declared.decide).toBe(true);
    expect(declared.npm).toBe(ModelProtocolPackage.OPENAI_COMPATIBLE);
    // 預設模型在使用者的 proxy 上不一定存在，每一道發往它們的請求都會失敗
    expect(declared.models).toBeUndefined();
  });

  it("已存在使用者設定時不覆寫", async () => {
    const plugin = await LitellmPlugin();
    const mine = { name: "My LiteLLM", models: { "acme-coder": { id: "acme-coder", name: "acme-coder" } } };
    const configObj: any = { provider: { [PROVIDER_ID]: mine } };
    await plugin.config(configObj);

    expect(configObj.provider[PROVIDER_ID]).toBe(mine);
  });
});

describe("LitellmPlugin / loader fetch", () => {
  it("同時注入 Bearer 與 x-api-key 雙標頭", async () => {
    const plugin = await LitellmPlugin();

    let capturedHeaders: Headers | undefined;
    const originalFetch = globalThis.fetch;
    // Mock 全域 fetch 驗證送出的 headers
    globalThis.fetch = (async (input: any, init: any) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any;

    try {
      const authData = {
        type: "api",
        key: "fake-test-api-key-not-a-secret",
        metadata: { baseURL: "http://localhost:4000" },
      };
      const loader = await plugin.auth.loader(async () => authData as any);
      expect(loader.baseURL).toBe("http://localhost:4000/v1");

      await loader.fetch!("http://localhost:4000/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      expect(capturedHeaders?.get("authorization")).toBe("Bearer fake-test-api-key-not-a-secret");
      expect(capturedHeaders?.get("x-api-key")).toBe("fake-test-api-key-not-a-secret");
      expect(capturedHeaders?.get("x-litellm-source")).toBe("magpie");
      expect(capturedHeaders?.get("anthropic-version")).toBe("2023-06-01");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("遭遇 401 且若明確為模型未提供時標記 kept", async () => {
    const plugin = await LitellmPlugin();

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      return new Response(JSON.stringify({ error: "model_not_found" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }) as any;

    try {
      const authData = {
        type: "api",
        key: "fake-test-api-key-not-a-secret",
        metadata: { baseURL: "http://localhost:4000" },
      };
      const loader = await plugin.auth.loader(async () => authData as any);
      const res = await loader.fetch!("http://localhost:4000/v1/chat/completions");

      expect(res.status).toBe(401);
      expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("LitellmPlugin / provider.models 拒絕失效的 key", () => {
  it("/model/info 回 401 時丟出 signIn expired 的錯誤，不退回預設模型", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(
          JSON.stringify({
            error: { message: "Authentication Error, Invalid API key provided.", type: "token_not_found_in_db" },
          }),
          { status: 401 },
        ),
    });
    try {
      const plugin = await LitellmPlugin();
      const call = plugin.provider.models(
        { models: {} },
        {
          auth: {
            type: "api",
            key: "fake-test-api-key-not-a-secret",
            metadata: { baseURL: `http://127.0.0.1:${server.port}` },
          },
        },
      );

      await expect(call).rejects.toMatchObject({ signIn: "expired" });
    } finally {
      server.stop(true);
    }
  });
});

describe("LitellmPlugin / baseURL 驗證", () => {
  it("留空仍允許送出，但提示會指向本機預設位址", async () => {
    const validate = await baseURLValidate();
    const message = validate("");

    expect(message).toContain(DEFAULT_BASE_URL);
    expect(message).toContain("on this machine");
    // 提示不應擋掉留空：既有使用者依賴留空使用預設值
    expect(message).not.toMatch(/invalid|enter a valid/i);
    expect(validate("   ")).toBe(message);
  });

  it.each([["http://litellm.example.com"], ["http://litellm.internal:4000"], ["http://192.168.1.20:4000"]])(
    "遠端主機搭配 http 時警告明文傳輸：%s",
    async (value) => {
      const message = (await baseURLValidate())(value);

      expect(message).toContain("unencrypted");
      expect(message).toContain("https://");
    },
  );

  it.each([
    ["http://127.0.0.1:4000"],
    ["http://localhost:4000"],
    ["http://LOCALHOST:4000"],
    ["http://0.0.0.0:4000"],
    ["http://[::1]:4000"],
  ])("loopback 主機搭配 http 不誤報：%s", async (value) => {
    expect((await baseURLValidate())(value)).toBeUndefined();
  });

  it.each([[`${DEFAULT_BASE_URL}/v1`], ["https://litellm.internal.example.com"], ["https://litellm.example.com/v1"]])(
    "https 遠端與帶 /v1 的位址不警告：%s",
    async (value) => {
      expect((await baseURLValidate())(value)).toBeUndefined();
    },
  );

  it.each([["not a url"], ["litellm.example.com"], ["ftp://example.com"]])(
    "無法解析或非 http(s) 的位址要求重填：%s",
    async (value) => {
      expect((await baseURLValidate())(value)).toContain("URL");
    },
  );

  it("驗證訊息一律用英文", async () => {
    const validate = await baseURLValidate();
    for (const value of ["", "not a url", "ftp://example.com", "http://litellm.example.com"]) {
      expect(validate(value)).not.toMatch(/[\u3000-\u9fff]/);
    }
  });
});

describe("LitellmPlugin / provider.models 保留既有清單", () => {
  it("兩個探索端點都失敗時回傳 Magpie 既有的同一個清單物件", async () => {
    // 假 gateway 兩端點皆 404：不會進入目錄載入，因此不連 models.dev、也不寫入真實 ~/.cache
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("nope", { status: 404 }) });
    try {
      const plugin = await LitellmPlugin();
      const existing = { "acme-coder": { id: "acme-coder", name: "acme-coder" } };
      const out = await plugin.provider.models(
        { models: existing },
        {
          auth: {
            type: "api",
            key: "fake-test-api-key-not-a-secret",
            metadata: { baseURL: `http://127.0.0.1:${server.port}` },
          },
        },
      );
      expect(out).toBe(existing);
    } finally {
      server.stop(true);
    }
  });
});

describe("LitellmPlugin / chat.headers", () => {
  it("注入對話 sessionID 至 x-litellm-session-id 標頭", async () => {
    const plugin = await LitellmPlugin();
    const chatHeadersHook = (plugin as any)["chat.headers"];

    const input = {
      model: { providerID: PROVIDER_ID },
      sessionID: "sess-abc-123",
    };
    const output = { headers: {} as Record<string, string> };

    await chatHeadersHook(input, output);
    expect(output.headers["x-litellm-session-id"]).toBe("sess-abc-123");
  });
});

describe("LitellmPlugin / usage 的語系", () => {
  /** 只回一份 key/info，足以上色一個視窗 */
  function mockBudget() {
    globalThis.fetch = (async (input: any) => {
      const url = new URL(String(input));
      if (url.pathname === "/key/info")
        return new Response(
          JSON.stringify({ info: { spend: 2, max_budget: 10, budget_duration: "7d", user_id: null, team_id: null } }),
          { status: 200 },
        );
      return new Response("Not found", { status: 404 });
    }) as any;
  }

  const auth = () => Promise.resolve({ type: "api", key: "sk-test", metadata: { baseURL: "http://localhost:4000" } });

  it("Magpie 傳入 locale 時採用它（未來的 API 也接得上）", async () => {
    const originalFetch = globalThis.fetch;
    const saved = { ...process.env };
    try {
      mockBudget();
      process.env.LANG = "en_US.UTF-8";
      const plugin = await LitellmPlugin();

      const usage = await plugin.auth.usage(auth, undefined, { locale: "zh-CN" });
      expect(usage.windows[0].name).toBe("Key · 每周");
      expect(usage.balance).toBe("$8.00（Key · 每周）");
    } finally {
      globalThis.fetch = originalFetch;
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });

  it("Magpie 沒傳 locale 時，跟著環境變數", async () => {
    const originalFetch = globalThis.fetch;
    const saved = { ...process.env };
    try {
      mockBudget();
      process.env.MAGPIE_LANG = "zh-TW";
      const plugin = await LitellmPlugin();

      const usage = await plugin.auth.usage(auth);
      expect(usage.windows[0].name).toBe("Key · 每週");
    } finally {
      globalThis.fetch = originalFetch;
      delete process.env.MAGPIE_LANG;
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});
