# Verification status and environment differences

繁體中文：[docs/verification.md](../verification.md)

Only items actually executed in integration or wire tests are marked verified below. Everything else is backed by source code and unit tests (`bun test`) and is explicitly listed as such.

## Isolated test environment

End-to-end checks ran in an isolated environment without touching local Magpie settings or daemons:

- **Runtime**: Magpie CLI `0.1.4584`; plugin host on Bun `1.4.2` (downloaded by Magpie).
- **Directory isolation**: `HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, and `XDG_DATA_HOME` pointed to a temporary directory.
- **Mock proxy**: a fake LiteLLM server on a random port of `127.0.0.1`, recording incoming headers and wire model IDs.

## Verified items

| Item | Result |
| --- | --- |
| Local directory install (`magpie plugin add <path>`) | Passed |
| npm tarball install (unpacked `npm pack`, containing only `files`) | Passed; Bun installed `zod@4.6.7`, provider `litellm` and its 3 static default models loaded |
| GitHub install (`github:et84121/magpie-provider-litellm`) | Passed; `zod@4.6.7` installed alongside and loaded |
| npm registry install (`magpie plugin add magpie-provider-litellm`) | Passed on `0.1.1`; provider `litellm` and its 3 default models loaded |
| Model discovery (`/model/info`); embedding rows dropped | Passed |
| Anthropic (`/v1/messages`, streamed) via Magpie CLI | Passed; wire model is `model_name`, with `x-api-key`, `anthropic-version: 2023-06-01`, and `x-litellm-source: magpie` |
| OpenAI-compatible (`/v1/chat/completions`, streamed) via Magpie CLI | Passed |
| OpenAI Responses (`/v1/responses`) | Direct plugin loader call passed (streamed). Not selectable through Magpie CLI: `magpie model api ... responses` reports `litellm` has no responses endpoint and requires More endpoints in Magpie's editor |
| Quota (`magpie quota`) reading `/key/info`, `/user/info`, `/team/info` | Passed |
| 401 `"invalid api key"` wording (wire test) | `X-Magpie-Sign-In: expired` |
| 401 model unavailable (`model_not_found`, wire test) | `X-Magpie-Sign-In: kept` |
| 401 undecidable body (plain `Unauthorized`, wire test) | `X-Magpie-Sign-In: kept` |
| 429 with `Retry-After: 7` (wire test) | Status and `Retry-After` kept; `error.message` gains RPM note and suggested wait |

The 401 and 429 rows come from wire tests calling the plugin loader directly; `magpie provider test` displays the 401 message and 429 note as well. Note: an earlier wire test verified `auth_error` returning `expired`, before the rule changed so bare `auth_error` no longer implies `expired` (see [401, 429 and session tracking](errors.md)); the updated rule is covered by unit tests.

## Unverified or unit-test-only

- **Running under OpenCode**: OpenCode is not installed locally and was not tested.
- **End-to-end Codex usage**: not tested end-to-end.
- **`x-litellm-session-id` end-to-end**: `magpie provider test` does not pass `sessionID`, so it was not exercised through Magpie's gateway; the hook itself is covered by `tests/plugin.test.ts`.
- **`LITELLM_BASE_URL` and compound key format**: covered by code and `tests/protocol.test.ts`, not driven through Magpie CLI.
- **Updated 401 rules in wire tests**: removing bare `auth_error` and adding `blocked` happened after the wire tests above; current coverage is in `tests/sign-in.test.ts` and `tests/fetch-interceptor.test.ts`.
- **Magpie account state after 401**: only the plugin's outgoing `X-Magpie-Sign-In` header was verified, not Magpie's account rotation or re-sign-in prompt.

## Known environment differences

- **Bun 1.3.x `clone()` order**: on Bun 1.3.x, reading `res.body` before `clone()` leaves an already-buffered 401 body empty. The plugin clones first (`src/bounded-body.ts`), and unit tests on Bun 1.3.14, 1.4.4, and 1.4.5 confirm full bodies are preserved. OpenCode's embedded Bun has not been tested.
- **Bun-only runtime**: `src/limits.ts` calls `Bun.file` and `Bun.write`, so the plugin only runs under Bun (not plain Node.js).
- **Cache path uses `HOME`**: `models.dev` cache writes to `${process.env.HOME ?? "."}/.cache/magpie-provider-litellm/models-dev.json` rather than reading `XDG_CACHE_HOME`.
