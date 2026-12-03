# 模型探索與協定路由

English: [docs/en/models.md](en/models.md)

外掛從 LiteLLM 動態探索模型，依模型族系與端點宣告指派原生協定，並在 LiteLLM 缺少 token 上限時從 `models.dev` 補齊。所有送上 proxy 的 wire model ID 一律維持 LiteLLM 的 `model_name`。

## 原生協定路由

每個模型都會被指派到三個 AI SDK 協定套件之一。判定由上到下依序執行（`resolveModelProtocol`），命中即停止：

| 順序 | 條件 | 協定套件 | 呼叫端點 |
| --- | --- | --- | --- |
| 1 | **Claude／Anthropic 族系**：`litellm_provider` 或 `custom_llm_provider` 為 `anthropic`、`base_model` 含 `claude` 或 `anthropic`，或模型 ID 符合 `anthropic`／`claude`／`opus`／`sonnet`／`haiku` 詞邊界樣式 | `@ai-sdk/anthropic` | `/v1/messages` |
| 2 | **開源／第三方保護**：模型 ID、`base_model` 或 provider 符合 `deepseek`、`kimi`、`moonshot`、`glm`、`zhipu`、`qwen`、`minimax`、`mistral`、`codestral`、`llama`、`nemotron`、`grok`、`yi`、`baichuan` | `@ai-sdk/openai-compatible` | `/v1/chat/completions` |
| 3 | **OpenAI Responses 族系**：非 Claude 且非開源系，且符合下述 Responses 條件 | `@ai-sdk/openai` | `/v1/responses` |
| 4 | **其餘所有對話模型** | `@ai-sdk/openai-compatible` | `/v1/chat/completions` |

OpenAI Responses 族系（`isOpenAIResponsesFamily`）的判定規則：

- 若 `model_info.supported_endpoints` 是非空陣列，**只以它為準**：包含含 `responses` 字樣的項目才走 Responses，否則強制不走 Responses（不依名稱猜測）。
- 若未宣告 `supported_endpoints`（或為空陣列），才檢查模型 ID 或 `base_model` 是否符合 OpenAI 新架構樣式（`gpt-5` 至 `gpt-9`、`gpt-4o`、`gpt-4.5`、`gpt-chat`、`o1`、`o3`、`o4`、`codex`，允許 `ft:` 前綴）。

尚未登入或首次探索成功前，`config` Hook 會先宣告三個靜態預設模型：`claude-3-7-sonnet`（Anthropic，200k／64k）、`gpt-4o`（OpenAI Responses，128k／4096）與 `deepseek-chat`（Chat Completions，128k／8192）。

## 動態模型探索階梯

外掛先查資訊最完整的 `/model/info`，不可用時才退回 `/v1/models`（每次請求逾時 10 秒）。兩條路徑共用同一套模型組裝流程，權威性規則如下：

| 情況 | 行為 |
| --- | --- |
| `/model/info` 傳輸失敗、逾時、非 2xx、非 JSON、外層非 `{ data: [...] }`，或沒有任何合格列（全部損毀或皆為 wildcard） | 改查 `/v1/models`。 |
| `/model/info` 信封合法且 `data: []` | 視為權威的空清單，回傳 `{}` 清空模型，**不再降級**到 `/v1/models`。 |
| `/model/info` 有至少一筆合格列 | 視為權威結果；即使這些列全被判定為非對話模型而濾掉，也**不會**從 `/v1/models` 補回（避免把 embedding 誤當對話模型）。 |
| `/model/info` 與 `/v1/models` 皆不可用 | 回傳 `undefined`，Magpie 保留既有模型清單不覆蓋。 |

單列驗證規則：

- **模型 ID 不可為空、不可有前後空白、不可含 `*`**（wildcard 僅為路由規則，不是可呼叫模型）。不合格的列會被個別略過並在終端機印出警告，不影響同批其他列。
- 選填的 metadata 欄位若型別錯誤，只當作該欄位無證據，不丟掉整個模型。

### Wire model ID 與多部署合併

- **Wire model ID 一律是 `model_name`**：`id` 與 `api.id` 都原樣使用 LiteLLM 的 `model_name`（不做 trim），確保呼叫與 key／team 的 models 白名單一致。`litellm_params.model`（上游部署名）只用來查外部上限，**不會送上 proxy**。
- **同名部署合併**：若 `/model/info` 回傳多筆相同 `model_name`（負載平衡群組），外掛會合併成單一模型。基底 metadata 取第一個帶有任何非空欄位的部署；`max_input_tokens` 與 `max_output_tokens` 取所有部署中的**最小值**，避免請求打到上限較小的部署時失敗。

## 非對話模型排除

只要 `model_info.mode` 屬於下列 10 種非對話模式，就會從清單移除；其他或缺少 `mode` 的模型皆保留，不靠名稱猜測：

`completion`、`embedding`、`image_generation`、`audio_transcription`、`audio_speech`、`extraction`、`ocr`、`realtime`、`rerank`、`moderation`

**唯一例外**：若 `mode` 為 `completion`，但同時滿足 `litellm_provider` 為 `anthropic` 且 `supports_function_calling === true`，外掛會保留該模型供 Anthropic Messages 使用。

## 決策模型（System One）

外掛在 provider 設定宣告 `decide: true`，讓 Magpie 把帶 `decides: true` 的模型列為路由群組的分類器，而不是一般對話模型。

- **辨識條件**：`model_info.mode` 為 `evaluation` 或 `decisions`；或是沒有 `mode` 時，模型 ID 或 `model_info.base_model` 符合 `/(?:^|\/)(?:microsoft-)?decision-1$/i`（不分大小寫，允許路徑前綴與 `microsoft-` 前綴）。
- **不覆寫明確模式**：只要 `model_info.mode` 有明確其他值（例如 `chat`），就不會依名稱誤判為決策模型。
- **能力標記**：決策模型的 `capabilities.toolcall` 與 `capabilities.reasoning` 一律設為 `false`。
- **代理版本需求**：分類請求直接送往 [LiteLLM 原生的 `POST /v1/systemone`](https://docs.litellm.ai/docs/decisions)，LiteLLM 必須支援該端點與對應模型。

## 能力旗標與定價

- **Tool Call**：除決策模型外，只要 `supports_function_calling` 不是明確的 `false` 就為 `true`。
- **Reasoning**：決策模型為 `false`；其餘依序看 `supports_reasoning`（含明確 `false`）→ `mode === "reasoning"` → 名稱樣式（`deepseek-reasoner`、`o1`、`o3`、`o4`、`r1`）。
- **輸入與附件**：`input.text` 固定為 `true`；`input.image` 對應 `supports_vision === true`；`input.audio` 對應 `supports_audio_input === true`；`supports_vision` 或 `supports_pdf_input` 任一為 `true` 即開啟 `attachment`。
- **定價**：將 `input_cost_per_token`、`output_cost_per_token`、`cache_read_input_token_cost`、`cache_creation_input_token_cost` 乘上 `1,000,000` 轉為每百萬 token 單價；四個欄位皆無數字時不回報 `cost`。

## Token 上限與 models.dev 快取

上下文與輸出上限分別有明確的優先序，不依模型族系猜測數值：

| 上限類型 | 優先序（由高到低） | 保底行為 |
| --- | --- | --- |
| Context（`limit.context`） | 1. LiteLLM `max_input_tokens`（正數）<br>2. `models.dev` `context`<br>3. 保底 `128000` | 不使用 legacy `max_tokens`（LiteLLM 以它表示輸出上限），達保底時不印警告。 |
| Output（`limit.output`） | 1. LiteLLM `max_output_tokens`（正數）<br>2. LiteLLM legacy `max_tokens`（正數）<br>3. `models.dev` `output`<br>4. 保底 `4096` | 落到 `4096` 時在終端機印出 `console.warn`，列出缺少上限的模型名稱。 |

### models.dev 查表與快取規則

- **惰性載入**：只有在至少一個保留的模型缺少 context 或 output 上限時，才載入 `models.dev` 目錄（來源 `https://models.dev/api.json`，下載逾時 10 秒）。
- **官方來源白名單**：只投影並查詢四個官方 provider，順序為 `anthropic`、`azure`、`zhipuai`、`moonshotai`，不做全目錄掃描（避免同名模型誤取非官方值）。若 `litellm_params.model` 以 `azure_ai/` 或 `azure/` 開頭，會把 `azure` 排在最前面。
- **名稱正規化**：查表使用 `litellm_params.model`（缺值時用 `model_name`），去掉 `<route>/` 前綴後，同時嘗試原名與去掉 Foundry `FW-` 前綴的名稱（不分大小寫）。
- **本機快取**：存於 `~/.cache/magpie-provider-litellm/models-dev.json`（依 `process.env.HOME`，未設時用 `.`），TTL 為 24 小時，只儲存投影後的官方來源與上限欄位。
- **容錯策略**：快取損毀、形狀不合或時間戳落在未來（時鐘倒退）會重新下載；下載失敗、逾時或回傳格式不合時保留既有有效快取（即使已過期），不覆寫；舊版完整目錄快取也能經投影相容讀取；寫入快取失敗不影響當次探索結果。
