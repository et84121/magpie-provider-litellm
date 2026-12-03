# magpie-provider-litellm

A native LiteLLM proxy provider plugin for [Magpie](https://usemagpie.ai/).

It lets AI coding agents (Claude Code, Codex, OpenCode and the rest) use your own or hosted [LiteLLM](https://docs.litellm.ai/) proxy through Magpie, with **native protocol routing**, **dynamic model discovery** and **budget monitoring**.

English | [繁體中文](README.zh-TW.md) | [简体中文](README.zh-CN.md)

---

## Features

### 1. Native protocol routing

- The protocol follows the model family:
  - Claude models (`claude*`): `@ai-sdk/anthropic`, calling `/v1/messages`.
  - The OpenAI Responses family (decided by `isOpenAIResponsesFamily`): `@ai-sdk/openai`, calling `/v1/responses`.
  - Every other chat model (DeepSeek, Qwen, Llama, …): `@ai-sdk/openai-compatible`, calling `/v1/chat/completions`.
- On the Anthropic route, a request without `anthropic-version` is given `2023-06-01`.

### 2. Dynamic model discovery

- First: `/model/info`, which carries the context window, output limit, pricing (per million tokens, including cache read and write), tool calls, reasoning, and vision and PDF input; either of the last two turns on `attachment`.
- Then: `/v1/models`, when `/model/info` is unusable.
- Which answer wins, strongest first:
  - `/model/info` failing in transport, answering a non-2xx, answering something that is not JSON, having an envelope of the wrong shape, or having no usable row at all (every row corrupt or a wildcard) → ask `/v1/models`.
  - A valid envelope with `data: []` → an authoritative empty list. The models are cleared and it does **not** fall back to `/v1/models`.
  - Any usable row → authoritative. Even a list of nothing but non-chat models is **not** topped up from `/v1/models`, so an embedding is never mistaken for a chat model.
  - Both endpoints unusable → magpie keeps the model list it already had.
- Non-chat models (`model_info.mode` of `embedding`, `image_generation`, `audio_transcription`, `audio_speech`, `ocr`, `realtime`, `rerank`, `moderation`, `extraction` or `completion`) are dropped. Any other mode, or none, stays a chat model; the name is never guessed from.
- Decision models (`decides`) are recognised only by a `mode` of `evaluation` or `decisions`, or by the name `Decision-1` when there is no mode; an explicit other mode is never overridden by the name. Magpie offers these as a routing group's classifier rather than a chat model, and classification requests go straight to [LiteLLM's own `POST /v1/systemone`](https://docs.litellm.ai/docs/decisions), so the LiteLLM version must serve that endpoint and model.
- **The wire model id is always LiteLLM's `model_name`**: requests and the key's and team's model allowlists are matched against it. `litellm_params.model` (the upstream deployment name) is only read for external limits and the catalog, and is **never** sent to the proxy.
- Limits: LiteLLM's own numbers first, then the models.dev catalog when a value is missing, then a fallback output limit of 4096 with a warning in the terminal.
- The models.dev catalog is cached at `~/.cache/magpie-provider-litellm/models-dev.json` for 24 hours. A corrupt or wrongly shaped cache is downloaded again; a failed download leaves the last valid cache in place, even once it has expired.

### 3. Header completion

- Model requests (through the plugin loader's `fetch`) carry both `Authorization: Bearer <KEY>` and `x-api-key: <KEY>`, plus `x-litellm-source: magpie`, so a LiteLLM virtual key is not refused on the Anthropic route for a missing header.
- Model discovery and quota reads carry `Authorization` alone.

### 4. Budget and spend on the quota card

- Implements magpie's own `auth.usage` hook, reading LiteLLM's `/key/info`, `/user/info` and `/team/info` and turning each layer's budget into magpie windows.
- Layers, all readable with a virtual key:
  - **Key**: the total limit (`max_budget` + `budget_duration`), the multi-windows (`budget_limits`) and the per-model limits (`model_max_budget`, shown as a one-line summary).
  - **User**: the personal limit (`max_budget` + `budget_duration`).
  - **Team**: the team limit, only when the key belongs to a team (`team_id`).
  - **Team member**: the member's own limit (`litellm_budget_table.max_budget` in `team_memberships`) first, else the team's default (read from `team_member_budget_table` in `/team/info`, accepting the flat `team_member_budget`); nothing is shown when neither exists.
- Periods are named in the plugin's language: `1h`, `24h`/`1d`, `7d`, `30d`/`1mo`, `12mo`.
- A team key does not use a personal (User) budget: that layer is marked “(not counted for team keys)”, set to `aside` (shown, never blocking) and left out of the remaining balance.
- The remaining balance is the blocking limit with the least left, and names the layer it came from. When a limit's usage cannot be read, the limit itself is the upper bound.
- A layer that fails to read is listed as “(read failed)”, left out of the balance, and the balance is prefixed with “up to” to say it is only an upper bound. A team key's User layer failing changes nothing.
- Every limit window carries `span` (the period in seconds); informational rows that never block carry `aside: true`.
- Visible in magpie's desktop Quota card and with `magpie quota`.
- Team and key TPM (tokens per minute) are listed on the account's quota card. They are not a live remainder and play no part in magpie's routing.

### 5. 401, 429 and session tracking

- **401**: `X-Magpie-Sign-In: expired` is only set on evidence that the key is dead, which makes magpie poll for another account. In order:
  1. LiteLLM's error type is `expired_key` or `token_not_found_in_db` → `expired`. `auth_error` is the fallback type (a failed budget pre-check uses it too) and is not evidence on its own.
  2. An upstream provider error (`<Provider>Exception -`) → undecidable, `kept`, the account is left alone.
  3. Explicit «invalid / expired / blocked … key» wording → `expired`, even when the same message also names a model.
  4. The model not being served (`model_not_found`) → `kept`.
  5. Anything else, an empty body, an unreadable body, a body over 64 KiB, or a read over 250 ms → `kept`.
  - The 401's status and body are passed on untouched; a stale `content-length` and `content-encoding` are removed when the body is rewrapped.
- **429**: with clear evidence, the limiter and its dimension (RPM, TPM, concurrency, …) are appended to `error.message`, with the wait the server suggests. Evidence covers a gateway limit (`rate_limit_type` / `rate_limited_by` headers, or a `Rate limit exceeded for` prefix), an upstream provider, a cooling deployment and budget routing. A body over 64 KiB, a read over 250 ms or an unparsable body is passed on untouched. The original `Retry-After` is kept. The plugin never retries; failover stays magpie's.
- **Session**: the `chat.headers` hook adds magpie's `sessionID` as `x-litellm-session-id` (this provider only).

### 6. Interface language

What the plugin sends to magpie (window names, `display`, `balance` and the error line) is written in the user's language. English, Traditional Chinese and Simplified Chinese are supported.

- The signal, strongest first:
  1. A `locale` that magpie passes to the `usage` hook. magpie's plugin API has none yet; the plugin already reads it, so it takes over the day it appears.
  2. `MAGPIE_LANG`, the plugin's own override. Use it in a terminal, a script or a test: `MAGPIE_LANG=zh-CN magpie quota`.
  3. `LC_ALL`, `LC_MESSAGES`, `LANG`, the standard POSIX variables, and what `magpie quota` really sees.
- Accepted forms: `zh_TW.UTF-8`, `zh-TW`, `zh-Hant-HK`, `zh_CN`, `zh-Hans`, `en_US.UTF-8`, and so on. A bare `zh` with no region reads as Traditional Chinese.
- Anything unrecognised (`C`, `POSIX`, `fr_FR`, …) falls back to English rather than to a half-translated card.
- The dictionary lives in `src/budget-strings.ts`; adding a language there is one more entry, and the type checker names every string it is missing.

---

## Install

Magpie runs plugins on Bun (magpie downloads it; 1.4.2 was what was tested).

```bash
# A: npm
magpie plugin add magpie-provider-litellm

# B: from GitHub
magpie plugin add github:et84121/magpie-provider-litellm

# C: a local folder (development)
magpie plugin add /path/to/magpie-provider-litellm

# what is installed
magpie plugin
```

The npm and GitHub installs bring the runtime dependency `zod` with them.

---

## Sign in

```bash
magpie plugin login litellm
```

1. **LiteLLM Base URL**: for example `http://127.0.0.1:4000` or `https://litellm.internal.example.com`. Left empty, it is `http://127.0.0.1:4000`. With or without `/v1` works.
2. **LiteLLM API Key**: a virtual key or the master key.

What signing in does (verified):

- It makes **no request and checks no key**: whatever you type is stored, and a wrong key still shows as signed in.
- The model list is discovered on magpie's next read (`magpie models`, `magpie plugin`, `magpie provider test`). A successful discovery replaces the list with LiteLLM's; a failed one keeps the list it had. Whether the key works is answered by the first request or by `magpie quota`.

Base URL, resolved on every call:

1. The compound key field `https://host <key>` (separated by a space, a comma, `#` or `|`).
2. The Base URL saved at sign-in.
3. `LITELLM_BASE_URL`.
4. `http://127.0.0.1:4000`.

---

## Use

```bash
# the models, as litellm/<model_name>
magpie models

# connectivity and protocol (<model>: a model name on your LiteLLM)
magpie provider test litellm <model>

# the budgets and spend
magpie quota
```

---

## In coding agents

Once signed in, LiteLLM's models appear as `litellm/<model_name>` and can be given to an agent:

- **Claude Code**: `litellm/<claude model>`, on the Anthropic Messages route.
- **Codex**: pick `litellm/<model-name>` in magpie. (Not tested.)
- **OpenCode**: pick `litellm/<model-name>` in `opencode.json` or the UI. (Not tested.)

---

## Local tests

```bash
cd /path/to/magpie-provider-litellm
bun install --frozen-lockfile
bun check
bun run lint
bun fmt --check src tests
bun test
```

CI runs Bun 1.4.5 (see `.github/workflows`).

---

## Release and signing

Releases only happen in GitHub Actions, never with `npm publish` on a laptop: signing and provenance only trust CI's OIDC identity, and an artifact published from a laptop has no verifiable origin.

```bash
git tag v0.1.1 && git push origin v0.1.1
```

`.github/workflows/publish.yml` then, in order:

1. Runs `ci.yml` (`bun check`, lint, fmt, test) and stops on any failure.
2. Checks the tag against `package.json`, and `npm pack`s the tarball.
3. `actions/attest-build-provenance` attests the tarball (`gh attestation verify` checks it).
4. `npm publish <tarball> --provenance` has npm sign a Sigstore provenance attestation naming the repo, commit and workflow.
5. Creates the GitHub release with the tarball attached.
6. The `verify` job checks it back: the attestation is on npm, `npm audit signatures` passes, and the tarball npm serves matches the GitHub attestation's digest.

`gh workflow run publish.yml -f version=X` re-runs only that verification for a version already published.

### The first release (bootstrap)

npm has no package to bind a trusted publisher to before the first publish, so that one needs a short-lived `NPM_TOKEN`:

1. Create a token. The package does not exist yet, so a granular token cannot name it: choose Packages → All packages, permission Read and write, and **tick bypass 2FA** (the equivalent of a Classic automation token). Without it, CI stops at `EOTP`.
2. Save it as the repo secret `NPM_TOKEN`.
3. Push the tag.

That is how `0.1.0` went out. Since `0.1.1` the trusted publisher is validated, `NPM_TOKEN` is deleted from the repo secrets, and OIDC is the only way to publish.

> npm has announced that from January 2027 a bypass-2FA token can no longer publish directly; it can only stage, for a maintainer to approve with 2FA ([announcement](https://github.blog/changelog/2026-07-31-restricting-npm-bypass-2fa-granular-access-tokens/)). After that, a bootstrap has to go through staged publishing, or do the first publish once where 2FA is available.

### Afterwards (no long-lived token at all)

1. npmjs.com → the package → Settings → Trusted Publisher → GitHub Actions:
   - Organization or user: `et84121`
   - Repository: `magpie-provider-litellm`
   - Workflow filename: `publish.yml`
   - Tick Allow `npm publish`
2. Delete the `NPM_TOKEN` secret.
3. Set the package's Publishing access to "Require two-factor authentication and disallow tokens".

One workflow serves both stages: without `NPM_TOKEN`, the npm CLI falls back to OIDC.

### How a user checks it

```bash
# the provenance attestation on npm
npm view magpie-provider-litellm dist.attestations.url

# after installing: registry signatures and attestations
npm audit signatures

# the GitHub build attestation against the tarball on the release
gh attestation verify magpie-provider-litellm-0.1.1.tgz --repo et84121/magpie-provider-litellm
```

---

## What was verified

Only what was actually run is listed. Everything else is the code and the unit tests, and says so.

### Tested in an isolated environment (magpie CLI + a fake LiteLLM)

Environment:

- magpie CLI 0.1.4584; the plugin host on Bun 1.4.2 (downloaded by magpie).
- `HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME` and `XDG_DATA_HOME` pointed at a temporary directory, so the user's magpie settings, data and background processes are untouched.
- A fake LiteLLM on a random port of `127.0.0.1`, recording the headers and wire model ids it receives.

| Item | Result |
| --- | --- |
| Install from a local folder (`magpie plugin add <path>`) | Passed |
| Install from the npm tarball (unpacked `npm pack`, only the files `files` lists) | Passed; Bun installed `zod@4.6.7`, and provider `litellm` loads |
| Install from GitHub (`github:et84121/magpie-provider-litellm`) | Passed; `zod@4.6.7` installed alongside |
| Install from npm (`magpie plugin add magpie-provider-litellm`) | Passed on 0.1.1; provider `litellm` loads |
| Model discovery (`/model/info`); embedding rows dropped | Passed |
| Anthropic (`/v1/messages`, streamed) through the magpie CLI | Passed; the wire model is `model_name`, with `x-api-key`, `anthropic-version: 2023-06-01` and `x-litellm-source: magpie` |
| OpenAI-compatible (`/v1/chat/completions`, streamed) through the magpie CLI | Passed |
| OpenAI Responses (`/v1/responses`) | Only by calling the plugin loader directly (streamed, passed). Not selectable through the magpie CLI: `magpie model api … responses` reports that litellm has no responses endpoint; it needs setting up in More endpoints in magpie's editor |
| Quota (`magpie quota`) reading `/key/info`, `/user/info`, `/team/info` | Passed |
| 401, dead key (`auth_error` type) | `X-Magpie-Sign-In: expired` |
| 401, "invalid api key" wording | `expired` |
| 401, model not served (`model_not_found`) | `X-Magpie-Sign-In: kept` |
| 401, undecidable body (plain `Unauthorized`) | `X-Magpie-Sign-In: kept` |
| 429 with `Retry-After: 7` | Status and `Retry-After` kept; `error.message` gains the RPM note and the suggested wait |

The 401 and 429 rows come from wire tests that call the plugin loader directly; `magpie provider test` shows the 401 message and the 429 note as well.

### Unverified, or covered by unit tests only

- **Running under OpenCode**: OpenCode is not installed here, so it was not tested.
- **The model list a fresh account starts with**: the plugin declares no default model, so a new sign-in has none until discovery succeeds. Covered by `tests/plugin.test.ts`.
- **`x-litellm-session-id` end to end**: `magpie provider test` does not pass a `sessionID`, so it never reached magpie's gateway; the hook itself is covered by `tests/plugin.test.ts`.
- **`LITELLM_BASE_URL` and the compound key format**: covered by the code and unit tests, not driven through magpie.
- **The 401 rules after they changed** (`auth_error` no longer deciding `expired` alone, `blocked` added): the wire tests above predate the change and only `tests/sign-in.test.ts` and `tests/fetch-interceptor.test.ts` cover the new rules.
- **What magpie does to the account after a 401** (switching accounts, marking it for a new sign-in): only the headers the plugin sends were verified.

### Known environment differences

- On Bun 1.3.x, reading `res.body` before `clone()` leaves an already-buffered 401 body empty; the plugin clones first. Unit tests on Bun 1.3.14, 1.4.4 and 1.4.5 all see the whole body. OpenCode's embedded Bun was not tested.
- The plugin uses `Bun.file` and `Bun.write` (`src/limits.ts`), so it only runs under Bun.
