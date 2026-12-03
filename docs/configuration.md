# 設定與登入

English: [docs/en/configuration.md](en/configuration.md)

安裝外掛後，用 `magpie plugin login litellm` 儲存代理位址與金鑰即可開始使用；連線位址在每次呼叫時動態解析，支援單獨填寫 Base URL、環境變數與複合 key 格式。

## 安裝方式

Magpie 在內建下載的 Bun 環境執行外掛（實測版本為 Bun 1.4.2）。三種安裝來源皆可，npm 與 GitHub 來源會一併安裝執行期依賴 `zod`。

```bash
# 方式 A：npm（一般使用）
magpie plugin add magpie-provider-litellm

# 方式 B：GitHub 來源
magpie plugin add github:et84121/magpie-provider-litellm

# 方式 C：本地目錄（開發或除錯）
magpie plugin add /path/to/magpie-provider-litellm

# 檢視已安裝的外掛與狀態
magpie plugin
```

## 登入與實際行為

執行登入指令後，Magpie 會依序詢問兩個欄位：

```bash
magpie plugin login litellm
```

1. **LiteLLM Base URL**：例如 `http://127.0.0.1:4000` 或 `https://litellm.internal.example.com`。留空則使用預設值 `http://127.0.0.1:4000`；非空字串會以 `new URL(...)` 檢查格式。尾端有無 `/v1` 皆可。
2. **LiteLLM API Key**：填入 LiteLLM Virtual Key 或 Master Key（輸入提示為 `sk-...`）。

登入流程有兩點必須注意（已實測）：

- **不發出請求，也不驗證金鑰**：外掛不實作 `authorize` 函式，Magpie 會直接把 Base URL 存到 `auth.metadata.baseURL`、把金鑰存到 `auth.key`。即使填入錯誤的金鑰，介面仍會顯示登入成功。
- **模型探索與驗證延後到下次讀取**：模型清單在下一次 Magpie 讀取時才探索（`magpie models`、`magpie plugin`、`magpie provider test`），探索成功才替換清單，失敗則保留既有清單。金鑰是否有效要透過第一次模型呼叫或 `magpie quota` 確認。

## Base URL 解析優先序

`loader`（模型請求）、`usage`（預算查詢）與 `models`（模型探索）三個 Hook 共用同一套解析規則（`resolveConnection`），每次呼叫時即時判定，優先序由高到低如下：

| 優先序 | 來源 | 說明 |
| --- | --- | --- |
| 1 | 複合 key 格式（`auth.key`） | 在 API Key 欄位一次貼入「URL + 分隔符 + Key」，覆蓋其他所有位址設定。 |
| 2 | 登入儲存的 `auth.metadata.baseURL` | 透過 `magpie plugin login litellm` 填寫的 Base URL；純空白視為未設定。 |
| 3 | 環境變數 `LITELLM_BASE_URL` | 每次呼叫時即時讀取；純空白視為未設定。 |
| 4 | 內建預設值 | `http://127.0.0.1:4000`。 |

### 複合 key 格式

適合需要快速切換或只透過單一 key 欄位傳入位址的情境。格式必須以 `http://` 或 `https://` 開頭，後接分隔符與金鑰：

```text
https://litellm.internal.example.com sk-xxxxxxxx
```

- **支援的分隔符**：空白（含多個空白）、逗號 `,`、`#`、`|`。
- **防誤判規則**：只有「開頭為 `http://` 或 `https://`」的字串才會拆解；一般金鑰若中段含有 `http` 字樣，會原樣保留為純 API Key（只去除前後空白）。

### 路徑正規化（有無 `/v1` 皆可）

解析後的 `baseURL` 會先去除前後空白與尾端多餘斜線，再依端點類型補或去 `/v1`：

- **管理端點（`getManagementBase`）**：若尾端含 `/v1` 會先移除，用於 `/model/info`、`/key/info`、`/user/info`、`/team/info`。
- **模型呼叫端點（`getApiBase`）**：若尾端不含 `/v1` 會補上 `/v1`，用於 `/v1/models`、`/v1/messages`、`/v1/responses`、`/v1/chat/completions`。

## 認證與來源標頭

外掛會依請求類型注入不同標頭，避免 LiteLLM Virtual Key 在 Anthropic 路由被拒絕：

| 請求類型 | 注入的標頭 | 說明 |
| --- | --- | --- |
| 模型呼叫（`auth.loader` 的 `fetch`） | `Authorization: Bearer <KEY>`、`x-api-key: <KEY>`、`x-litellm-source: magpie` | 保留原 `Request` 標頭並疊加 `init.headers`；`apiKey` 非空時同時寫入雙認證標頭。 |
| Anthropic Messages 呼叫 | `anthropic-version: 2023-06-01` | 當請求 URL 路徑包含 `messages` 片段（如 `/v1/messages`、`/v1/messages/count_tokens`）且尚未帶 `anthropic-version` 時自動補上。 |
| 模型探索與預算查詢 | `Authorization: Bearer <KEY>` | `/model/info`、`/v1/models`、`/key/info`、`/user/info`、`/team/info` 只帶 `Authorization`。 |

工作階段標頭 `x-litellm-session-id` 的注入條件見 [401、429 與工作階段追蹤](errors.md)。

## 驗證與在 Coding Agent 中使用

登入後可用三個指令確認模型、連線與額度：

```bash
# 列出探索到的模型（名稱為 litellm/<model_name>）
magpie models

# 測試連線與協定（<model_name> 換成 LiteLLM 上的模型名）
magpie provider test litellm <model_name>

# 檢視各層級預算與花費
magpie quota
```

在 Coding Agent 中指派 `litellm/<model_name>` 即可使用：

- **Claude Code**：指定 `litellm/<claude 模型名>`，走 Anthropic Messages 路由（已實測）。
- **Codex**：在 Magpie 中切換為 `litellm/<model_name>`（未實測）。
- **OpenCode**：在 `opencode.json` 或介面中選用 `litellm/<model_name>`（未實測）。
