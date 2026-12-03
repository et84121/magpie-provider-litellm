# magpie-provider-litellm

[English](README.md) | 繁體中文 | [简体中文](README.zh-CN.md)

[Magpie](https://usemagpie.ai/) 的原生 [LiteLLM](https://docs.litellm.ai/) 代理 Provider 外掛。

讓 Claude Code、Codex、OpenCode 等 Coding Agent 透過 Magpie 連上自建或託管的 LiteLLM 代理，不用手動維護模型清單、協定切換或認證標頭。外掛會從代理探索模型、依模型族系切換原生協定、在 Magpie Quota 顯示多層級預算，並避免模型層級的 401 把健康帳號誤標為登入失效。

## 30 秒上手

```bash
# 1. 從 npm 安裝
magpie plugin add magpie-provider-litellm

# 2. 儲存代理位址（預設 http://127.0.0.1:4000，有無 /v1 皆可）與 API Key
magpie plugin login litellm

# 3. 探索模型並測試一個
magpie models && magpie provider test litellm <model_name>
```

金鑰錯誤會在登入時被拒絕。新帳號在探索成功前沒有任何模型。

## 支援功能

| 項目 | 行為 | 詳細 |
| --- | --- | --- |
| 原生協定路由 | Claude 走 `/v1/messages`，OpenAI Responses 族系走 `/v1/responses`，其餘對話模型走 `/v1/chat/completions` | [模型與路由](docs/models.md) |
| 動態模型探索 | 優先 `/model/info`，不可用才退回 `/v1/models`；略過非對話模型、合併同名部署、缺上限時查 `models.dev` | [模型與路由](docs/models.md) |
| 決策模型 | 把 LiteLLM 的決策／評估模型交給 Magpie 的路由分類器，經 `/v1/systemone` | [模型與路由](docs/models.md) |
| 多層級預算 | Key、User、Team、Team 成員上限，單模型額度與 TPM 顯示在 Quota 卡片 | [預算與 Quota](docs/quota.md) |
| 401 與 429 | 只有確認金鑰失效才送 `X-Magpie-Sign-In: expired`；429 補上限流來源與伺服器建議等待，不自動重試 | [錯誤與標頭](docs/errors.md) |
| 介面語言 | Quota 卡片文字依使用者語言：英文、繁體中文、簡體中文 | [預算與 Quota](docs/quota.md) |

## 限制

- **僅支援 Bun。** `src/limits.ts` 使用 `Bun.file` 與 `Bun.write`；Magpie 會自行提供 Bun。
- **OpenAI Responses 無法從 Magpie CLI 直接選用。** 外掛 loader 支援 `/v1/responses`，但 `magpie model api … responses` 無法選取，需在編輯器的 More endpoints 設定。
- **OpenCode 與 Codex 未做端到端實測。** 已實測的是 Magpie CLI 與 Claude Code 路由。
- **決策模型需要代理支援 `/v1/systemone`**，且 LiteLLM 版本要提供該端點。

## 文件

完整規則與邊界條件在 [`docs/`](docs/INDEX.md)：

- [設定與登入](docs/configuration.md) — 安裝來源、Base URL 優先序、複合 key、請求標頭、Coding Agent 用法
- [模型與協定路由](docs/models.md) — 探索階梯、協定判定、上限來源與 `models.dev` 快取、決策模型
- [預算與 Quota](docs/quota.md) — 四層預算、`aside` 與 `span`、剩餘額度、介面語言
- [錯誤與標頭](docs/errors.md) — 401 判定順序、429 提示、有界內文讀取、session 標頭
- [發佈與簽章驗證](docs/releasing.md) — CI、tag 發佈、OIDC Trusted Publisher、驗證簽章
- [驗證狀態](docs/verification.md) — 已實測、未驗證、Bun 執行環境差異

## 本地開發

```bash
bun install --frozen-lockfile
bun check && bun run lint && bun fmt --check src tests && bun test
```
