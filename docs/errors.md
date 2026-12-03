# 401、429 與工作階段追蹤

English: [docs/en/errors.md](en/errors.md)

外掛在模型呼叫回應上做三件事：精準判定 401 是否代表金鑰失效、為 429 補上人類可讀的限流來源與等待時間，以及將 Magpie 工作階段 ID 轉送到 LiteLLM。

## 401 與 `X-Magpie-Sign-In`

Magpie 收到沒有 `X-Magpie-Sign-In` 標頭的 401 會把帳號標記為需要重新登入。為了避免單一模型無權限或上游憑證錯誤把健康帳號踢掉，外掛對所有 401 都會明確加上 `X-Magpie-Sign-In`，且**只有確認是金鑰失效才送 `expired`**（觸發 Magpie 換號輪詢），其餘一律送 `kept`。

判定優先序（`classifyUnauthorized`，由上到下，命中即停止）：

| 優先序 | 條件 | 判定 | `X-Magpie-Sign-In` |
| --- | --- | --- | --- |
| 1 | `error.type` 或 `error.litellm_error_type` 為 `expired_key` 或 `token_not_found_in_db` | 金鑰失效 | `expired` |
| 2 | 錯誤訊息含上游供應商異常（`\b[A-Za-z]+Exception\s+-`） | 無法判定（上游部署憑證被拒，非使用者金鑰） | `kept` |
| 3 | 訊息含 `invalid`／`expired`／`blocked` 搭配 `token`／`api_key`／`api-key`／`api key`／`key`／`session`／`sign-in`／`sign in`（前後 60 字元內，不限順序） | 金鑰失效（即使同訊息也提到模型） | `expired` |
| 4 | 訊息含 `model_not_found`、`model ... not available`（80 字元內）或 `模型不支持` | 模型專屬失敗 | `kept` |
| 5 | 其餘情況：空白內文、不可讀、超過 64 KiB、超過 250 ms 或無明確線索 | 無法判定 | `kept` |

為什麼不採信單獨的 `auth_error`：`auth_error` 是 LiteLLM 的兜底錯誤類型（預算預扣失敗等情境也會回報），因此單獨出現時不作為金鑰失效證據。

回應處理：401 的 HTTP 狀態碼與原始內文完全保留；重新包裝 `Response` 時只移除過時的 `content-length` 與 `content-encoding`。

## 429 限流訊息補全

外掛對可解析的 429 JSON 回應，在原始 `error.message` 結尾附上 `[...]` 中文提示，說明限流來源、維度與伺服器建議等待秒數。原始訊息開頭、HTTP 狀態碼、`Retry-After` 與 JSON 其他欄位皆原樣保留。**外掛不自動重試**，備援切換交由 Magpie 負責。

### 來源分類優先序

| 優先序 | 判定依據 | 顯示來源 |
| --- | --- | --- |
| 1 | `error.message` 以 `No deployments available for selected model` 開頭 | LiteLLM 部署冷卻中，模型群組內的部署暫時停用 |
| 2 | `error.message` 以 `No deployments available - crossed budget` 開頭、`rate_limit_type` 為 `budget`，或 `error.type`／`error.litellm_error_type` 為 `budget_exceeded` | 預算已用盡 |
| 3 | 帶 `rate_limit_type` 或 `rate_limited_by` 標頭，或訊息以 `Rate limit exceeded for ` 開頭 | LiteLLM 閘道限流（可附帶作用範圍與維度） |
| 4 | 訊息符合 `(litellm.)?(RateLimitError: )?<Provider>Exception -` | 上游供應商限流 |
| 5 | 其餘含字串 `error.message` 的 429 JSON | 429 請求過多（來源未知） |

- **閘道作用範圍（`rate_limited_by` 或訊息前綴）**：對應 `api_key`（金鑰）、`team`（團隊）、`end_user`（終端使用者）、`model_per_key`（金鑰的個別模型）、`model_per_team`（團隊的個別模型）、`model_per_end_user`（終端使用者的個別模型）、`model_per_project`（專案的個別模型）。
- **限流維度**：優先讀取 `rate_limit_type` 標頭或訊息中的 `Limit type:`（`requests` → 每分鐘請求數 RPM、`tokens` → 每分鐘 Token 用量 TPM、`concurrent_requests` → 並行請求數）。若未提供，才從單一句子中明確斷言超限的字樣辨識 RPM、TPM 或 Token 吞吐量（同一訊息同時出現 RPM 與 TPM 時不猜測 RPM）。
- **`Retry-After` 解析**：支援秒數與三種 RFC 9110 HTTP-date（IMF-fixdate、RFC 850、asctime）。`0` 顯示「伺服器未要求等待」；正整數顯示「伺服器建議 N 秒後再試」；無效或已過期則省略。
- **原樣轉傳條件**：非 429、內文已讀（`bodyUsed`）、`content-type` 非 JSON（未帶 `content-type` 仍嘗試解析）、內文超過 64 KiB、讀取超過 250 ms、JSON 解析失敗，或沒有字串型別的 `error.message`。

## 有界內文讀取（401 與 429 共用）

診斷內文讀取有嚴格上限，避免大回應或慢速串流卡住請求：

- **大小上限**：64 KiB（`content-length` 標頭超標即直接放棄；串流累積超過 64 KiB 亦中止）。
- **時間上限**：250 ms。
- **先 `clone()` 再讀取**：先複製 `Response` 並只讀複製分支，保持原回應 body 未讀，同時避開 Bun 1.3.x 上先碰 `res.body` 再 `clone()` 導致內文變空的問題。

## 工作階段追蹤（`x-litellm-session-id`）

`chat.headers` Hook 會在每次對話請求送出前，將 Magpie 的 `sessionID` 寫入 `x-litellm-session-id` 標頭。此 Hook 只在 `input.model?.providerID === "litellm"` 且 `input.sessionID` 存在時生效，不會影響其他 provider。
