# Models and protocol routing

繁體中文：[docs/models.md](../models.md)

The plugin discovers models dynamically from LiteLLM, assigns each model to its native wire protocol, and fills missing token limits from `models.dev`. Every request sent to the proxy uses LiteLLM's exact `model_name` as the wire model ID.

## Native protocol routing

Each model is assigned one of three AI SDK protocol packages. Rules run top to bottom (`resolveModelProtocol`), stopping at the first match:

| Order | Condition | Protocol package | Endpoint |
| --- | --- | --- | --- |
| 1 | **Claude / Anthropic family**: `litellm_provider` or `custom_llm_provider` is `anthropic`, `base_model` includes `claude` or `anthropic`, or model ID matches word-bounded `anthropic` / `claude` / `opus` / `sonnet` / `haiku` | `@ai-sdk/anthropic` | `/v1/messages` |
| 2 | **Open-source / third-party guard**: model ID, `base_model`, or provider matches `deepseek`, `kimi`, `moonshot`, `glm`, `zhipu`, `qwen`, `minimax`, `mistral`, `codestral`, `llama`, `nemotron`, `grok`, `yi`, or `baichuan` | `@ai-sdk/openai-compatible` | `/v1/chat/completions` |
| 3 | **OpenAI Responses family**: neither Claude nor open-source, matching the Responses rules below | `@ai-sdk/openai` | `/v1/responses` |
| 4 | **All other chat models** | `@ai-sdk/openai-compatible` | `/v1/chat/completions` |

OpenAI Responses rules (`isOpenAIResponsesFamily`):

- When `model_info.supported_endpoints` is a non-empty array, it is **authoritative**: the model uses Responses only if an entry contains `responses`; otherwise it stays off Responses regardless of model name.
- When `supported_endpoints` is absent or empty, model ID or `base_model` is matched against OpenAI Responses naming (`gpt-5` through `gpt-9`, `gpt-4o`, `gpt-4.5`, `gpt-chat`, `o1`, `o3`, `o4`, `codex`, with optional `ft:` prefix).

Before sign-in or the first successful discovery, the `config` hook declares three static default models: `claude-3-7-sonnet` (Anthropic, 200k / 64k), `gpt-4o` (OpenAI Responses, 128k / 4096), and `deepseek-chat` (Chat Completions, 128k / 8192).

## Dynamic model discovery ladder

The plugin queries `/model/info` first and falls back to `/v1/models` only when `/model/info` is unusable (10-second timeout per request). Both paths share one assembly pipeline:

| Outcome | Behavior |
| --- | --- |
| `/model/info` fails in transport, times out, returns non-2xx or non-JSON, has a malformed `{ data: [...] }` envelope, or has zero usable rows (all corrupt or wildcard) | Fall back to `/v1/models`. |
| `/model/info` returns a valid envelope with `data: []` | Authoritative empty list: returns `{}` to clear models and does **not** fall back to `/v1/models`. |
| `/model/info` has at least one usable row | Authoritative result: even if every row is filtered out as non-chat, it is **not** topped up from `/v1/models` (preventing embeddings from appearing as chat models). |
| Both `/model/info` and `/v1/models` are unusable | Returns `undefined`; Magpie keeps its existing model list. |

Per-row validation:

- **Model IDs must be non-empty, have no leading or trailing spaces, and contain no `*`** (wildcards are routing patterns, not callable models). Invalid rows are skipped individually with a terminal warning without dropping sibling rows.
- Optional metadata fields with invalid types are treated as missing evidence (`undefined`) rather than invalidating the whole model.

### Wire model ID and multi-deployment merging

- **Wire model ID is always `model_name`**: both `id` and `api.id` use LiteLLM's exact `model_name` (untrimmed), matching proxy calls and key/team allowlists. `litellm_params.model` (the upstream deployment name) is only read for external limit lookup and is **never** sent to the proxy.
- **Duplicate `model_name` merging**: load-balanced deployments sharing a `model_name` merge into one model. Base metadata comes from the first deployment with any explicit non-null field; `max_input_tokens` and `max_output_tokens` take the **minimum** positive value across deployments so requests never exceed the smallest deployment.

## Non-chat model filtering

Models whose `model_info.mode` is one of these 10 values are excluded; any other or missing mode stays as a chat model (never guessed from model names):

`completion`, `embedding`, `image_generation`, `audio_transcription`, `audio_speech`, `extraction`, `ocr`, `realtime`, `rerank`, `moderation`

**Single exception**: a model with `mode: "completion"` is **kept** when `litellm_provider` is `"anthropic"` and `supports_function_calling === true`, allowing Anthropic Messages calls.

## Decision models (System One)

The provider sets `decide: true` so Magpie treats models flagged with `decides: true` as routing-group classifiers rather than chat models.

- **Detection**: `model_info.mode` is `evaluation` or `decisions`; or when `mode` is empty/missing, either model ID or `model_info.base_model` matches `/(?:^|\/)(?:microsoft-)?decision-1$/i` (case-insensitive, allowing path prefixes and `microsoft-`).
- **Explicit mode wins**: an explicit non-decision `mode` (such as `chat`) is never overridden by model name.
- **Capabilities**: decision models always get `toolcall: false` and `reasoning: false`.
- **Proxy requirement**: classification calls go straight to [LiteLLM's `POST /v1/systemone`](https://docs.litellm.ai/docs/decisions), so your LiteLLM version must serve that endpoint and model.

## Capabilities and pricing

- **Tool calling**: `true` unless the model is a decision model or `supports_function_calling === false`.
- **Reasoning**: `false` for decision models; otherwise `supports_reasoning` boolean (including explicit `false`) → `mode === "reasoning"` → name pattern (`deepseek-reasoner`, `o1`, `o3`, `o4`, `r1`).
- **Inputs and attachments**: `input.text` is always `true`; `input.image` mirrors `supports_vision === true`; `input.audio` mirrors `supports_audio_input === true`; `attachment` is `true` when either `supports_vision` or `supports_pdf_input` is `true`.
- **Pricing**: converts `input_cost_per_token`, `output_cost_per_token`, `cache_read_input_token_cost`, and `cache_creation_input_token_cost` × `1,000,000` (USD per million tokens); `cost` is omitted when all four are absent.

## Token limits and models.dev cache

Context and output limits follow separate priority ladders without guessing by model family:

| Limit | Priority (highest first) | Fallback note |
| --- | --- | --- |
| Context (`limit.context`) | 1. LiteLLM `max_input_tokens` (> 0)<br>2. `models.dev` `context`<br>3. Fallback `128000` | Never reads legacy `max_tokens` (LiteLLM uses it for output limit). No warning on fallback. |
| Output (`limit.output`) | 1. LiteLLM `max_output_tokens` (> 0)<br>2. LiteLLM legacy `max_tokens` (> 0)<br>3. `models.dev` `output`<br>4. Fallback `4096` | Prints a `console.warn` listing model names that fell back to `4096`. |

### models.dev lookup and caching

- **Lazy loading**: `https://models.dev/api.json` (10-second timeout) is only loaded if at least one included model is missing a context or output limit.
- **Official provider whitelist**: projects and searches only four official providers in order — `anthropic`, `azure`, `zhipuai`, `moonshotai` — avoiding same-named entries from unofficial providers. When `litellm_params.model` starts with `azure_ai/` or `azure/`, `azure` is searched first.
- **ID normalization**: looks up `litellm_params.model` (or `model_name` if absent), strips any `<route>/` prefix, and checks both the raw ID and the ID with a Foundry `FW-` prefix removed (case-insensitive).
- **Local cache**: stored at `~/.cache/magpie-provider-litellm/models-dev.json` (resolved from `process.env.HOME`, or `.` if unset) with a 24-hour TTL, saving only the projected subset and `fetchedAt`.
- **Resilience**: corrupt caches, invalid shapes, or future timestamps (clock skew) trigger a fresh download. If downloading fails or returns invalid data, the last valid cache stays in place and is reused even after expiry. Legacy full-catalog caches are projected on read. Cache write failures do not fail discovery.
