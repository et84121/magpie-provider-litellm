# 驗證狀態與環境差異

English: [docs/en/verification.md](en/verification.md)

本頁只把實際跑過整合或 wire 測試的項目列為已驗證；其餘行為以原始碼與單元測試（`bun test`）為準，並於下方明確區分。

## 隔離實測環境

端到端整合測試在隔離環境執行，不影響本機既有的 Magpie 設定與背景程序：

- **執行版本**：Magpie CLI `0.1.4584`；外掛 host 為 Bun `1.4.2`（由 Magpie 自行下載）。
- **目錄隔離**：將 `HOME`、`XDG_CONFIG_HOME`、`XDG_CACHE_HOME`、`XDG_DATA_HOME` 指向暫存目錄。
- **測試伺服器**：在 `127.0.0.1` 隨機埠啟動假 LiteLLM 伺服器，記錄收到的標頭與 wire model ID。

## 已實測項目

| 項目 | 結果 |
| --- | --- |
| 本地目錄安裝（`magpie plugin add <path>`） | 通過 |
| npm tarball 安裝（`npm pack` 解開後載入，只含 `files` 列出的檔案） | 通過；Bun 安裝 `zod@4.6.7`，provider `litellm` 與 3 個靜態預設模型載入正常 |
| GitHub 來源安裝（`github:et84121/magpie-provider-litellm`） | 通過；一併安裝 `zod@4.6.7` 並載入正常 |
| npm 套件安裝（`magpie plugin add magpie-provider-litellm`） | 於 `0.1.1` 通過；provider `litellm` 與 3 個預設模型載入正常 |
| 模型探索（`/model/info`）；embedding 列被略過 | 通過 |
| Anthropic 協定（`/v1/messages`，含串流）經 Magpie CLI | 通過；wire model 為 `model_name`，帶 `x-api-key`、`anthropic-version: 2023-06-01`、`x-litellm-source: magpie` |
| OpenAI 相容協定（`/v1/chat/completions`，含串流）經 Magpie CLI | 通過 |
| OpenAI Responses（`/v1/responses`） | 僅直接呼叫外掛 loader 通過（含串流）。經 Magpie CLI 無法直接選用：`magpie model api ... responses` 回報 litellm 沒有 responses 端點，需在 Magpie 編輯器的 More endpoints 另外設定 |
| Quota（`magpie quota`）讀取 `/key/info`、`/user/info`、`/team/info` | 通過 |
| 401「invalid api key」字樣（wire 測試） | `X-Magpie-Sign-In: expired` |
| 401 模型不可用（`model_not_found`，wire 測試） | `X-Magpie-Sign-In: kept` |
| 401 內文不可判定（純文字 `Unauthorized`，wire 測試） | `X-Magpie-Sign-In: kept` |
| 429 含 `Retry-After: 7`（wire 測試） | 狀態與 `Retry-After` 保留；`error.message` 附上 RPM 說明與建議秒數 |

上表 401 與 429 項目來自直接呼叫外掛 loader 的 wire 測試；`magpie provider test` 同樣會顯示 401 訊息與 429 說明。此外，早期 wire 測試曾驗證 `auth_error` 類型回傳 `expired`，但現行規則已改為「單獨 `auth_error` 不足以判定 `expired`」（見 [401、429 與工作階段追蹤](errors.md)），該規則變更目前由單元測試涵蓋。

## 未驗證或僅由單元測試涵蓋

- **OpenCode 實際執行環境**：本機未安裝 OpenCode，未實測。
- **Codex 端到端流程**：未實際透過 Codex 執行驗證。
- **`x-litellm-session-id` 端到端**：`magpie provider test` 不會傳入 `sessionID`，未經 Magpie gateway 實測；Hook 本身由 `tests/plugin.test.ts` 涵蓋。
- **`LITELLM_BASE_URL` 與複合 key 格式**：由程式碼與 `tests/protocol.test.ts` 涵蓋，未在 Magpie CLI 中實測。
- **401 規則調整後的 wire 測試**：`auth_error` 不再單獨判定 `expired`、新增 `blocked` 字樣等變更晚於前述 wire 測試，目前由 `tests/sign-in.test.ts` 與 `tests/fetch-interceptor.test.ts` 涵蓋。
- **401 後 Magpie 帳號的實際狀態變化**：僅驗證外掛送出的 `X-Magpie-Sign-In` 標頭，未驗證 Magpie 後續換號或標記需重新登入的行為。

## 已知環境差異

- **Bun 1.3.x 的 `clone()` 順序**：在 Bun 1.3.x 上，先讀 `res.body` 再 `clone()` 會讓已整包收到的 401 內文變空。外掛已在 `src/bounded-body.ts` 改為先 `clone()` 再讀，並在 Bun 1.3.14、1.4.4 與 1.4.5 的單元測試確認內文完整；OpenCode 內嵌的 Bun 版本未實測。
- **僅限 Bun 執行環境**：`src/limits.ts` 直接使用 `Bun.file` 與 `Bun.write`，無法在非 Bun 環境（例如純 Node.js）執行。
- **快取路徑依據 `HOME`**：`models.dev` 快取寫入 `${process.env.HOME ?? "."}/.cache/magpie-provider-litellm/models-dev.json`，不讀取 `XDG_CACHE_HOME`。
