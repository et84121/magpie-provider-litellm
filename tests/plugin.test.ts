/**
 * @fileoverview 測試 Magpie 外掛生命週期 Hooks 與 Header 注入行為
 */

import { describe, expect, it } from "bun:test";
import { LitellmPlugin, PROVIDER_ID } from "../src/index.js";
import { ModelProtocolPackage } from "../src/types.js";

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
