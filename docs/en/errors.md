# 401, 429 and session tracking

繁體中文：[docs/errors.md](../errors.md)

The plugin inspects model-call responses to classify 401 sign-in state accurately, append readable diagnostics to 429 rate-limit errors, and forward Magpie's session ID to LiteLLM.

## 401 and `X-Magpie-Sign-In`

Magpie marks an account as needing re-sign-in whenever a 401 lacks `X-Magpie-Sign-In`. To keep healthy accounts from being signed out on model-access or upstream-credential failures, the plugin attaches `X-Magpie-Sign-In` to every 401 and emits `expired` **only on proven key failure** (triggering Magpie account rotation); everything else gets `kept`.

Decision priority (`classifyUnauthorized`, top to bottom, first match wins):

| Order | Condition | Classification | `X-Magpie-Sign-In` |
| --- | --- | --- | --- |
| 1 | `error.type` or `error.litellm_error_type` is `expired_key` or `token_not_found_in_db` | Key failure | `expired` |
| 2 | Error message contains an upstream provider exception (`\b[A-Za-z]+Exception\s+-`) | Undetermined (deployment credential failure, not user's key) | `kept` |
| 3 | Message pairs `invalid` / `expired` / `blocked` with `token` / `api_key` / `api-key` / `api key` / `key` / `session` / `sign-in` / `sign in` within 60 chars (either order) | Key failure (even if the message also names a model) | `expired` |
| 4 | Message matches `model_not_found`, `model ... not available` (within 80 chars), or `模型不支持` | Model-specific failure | `kept` |
| 5 | Anything else: empty, unreadable, > 64 KiB, > 250 ms, or unrecognized wording | Undetermined | `kept` |

Why `auth_error` alone is excluded: LiteLLM uses `auth_error` as a catch-all error type (including failed budget pre-checks), so it is not evidence of a dead key by itself.

Response preservation: the 401 status code and original body pass through unchanged; rewrapping drops only stale `content-length` and `content-encoding` headers.

## 429 rate-limit message enrichment

For parseable 429 JSON responses with a string `error.message`, the plugin appends a Chinese `[...]` diagnostic hint naming the limiter source, dimension, and suggested wait time. The original message prefix, HTTP status, `Retry-After`, other headers, and remaining JSON fields stay intact. **The plugin never retries**; failover remains Magpie's responsibility.

### Source classification order

| Order | Trigger | Reported source |
| --- | --- | --- |
| 1 | `error.message` starts with `No deployments available for selected model` | Deployment cooldown (`LiteLLM 部署冷卻中，模型群組內的部署暫時停用`) |
| 2 | `error.message` starts with `No deployments available - crossed budget`, `rate_limit_type` is `budget`, or `error.type` / `error.litellm_error_type` is `budget_exceeded` | Budget exhausted (`預算已用盡`) |
| 3 | `rate_limit_type` or `rate_limited_by` header present, or message starts with `Rate limit exceeded for ` | LiteLLM gateway (`LiteLLM 閘道限流`, with optional scope and dimension) |
| 4 | Message matches `(litellm.)?(RateLimitError: )?<Provider>Exception -` | Upstream provider (`上游供應商限流`) |
| 5 | Any other 429 JSON with a string `error.message` | Unknown source (`429 請求過多（來源未知）`) |

- **Gateway scopes (`rate_limited_by` or message prefix)**: maps `api_key`, `team`, `end_user`, `model_per_key`, `model_per_team`, `model_per_end_user`, and `model_per_project`.
- **Dimensions**: prefers `rate_limit_type` or `Limit type:` (`requests` → RPM, `tokens` → TPM, `concurrent_requests` → concurrency). Otherwise inspects individual sentence clauses that directly assert a limit was exceeded/reached/exhausted for RPM, TPM, or token throughput (omits RPM when TPM or token throughput is also asserted).
- **`Retry-After` parsing**: accepts integer delta-seconds and all three RFC 9110 HTTP-date formats (IMF-fixdate, RFC 850, asctime). `0` reports no wait required; positive seconds report the suggested wait; invalid or past dates are omitted.
- **Pass-through conditions**: non-429 status, `bodyUsed`, non-JSON `content-type` (missing `content-type` is still attempted), > 64 KiB, > 250 ms, invalid JSON, or missing string `error.message`.

## Bounded diagnostic reads (shared by 401 and 429)

Diagnostic body reads are strictly capped so slow or oversized responses never block traffic:

- **Size cap**: 64 KiB (aborts immediately if `content-length` exceeds 64 KiB, or while streaming once bytes exceed 64 KiB).
- **Time cap**: 250 ms.
- **Clone first**: clones the `Response` (`res.clone()`) before touching `res.body`, keeping the original stream unread and avoiding a Bun 1.3.x bug where reading `res.body` before `clone()` empties buffered bodies.

## Session tracking (`x-litellm-session-id`)

The `chat.headers` hook forwards Magpie's `sessionID` as `x-litellm-session-id` on outgoing chat requests. It runs only when `input.model?.providerID === "litellm"` and `input.sessionID` is present, leaving other providers untouched.
