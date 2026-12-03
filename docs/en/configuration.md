# Configuration and sign-in

繁體中文：[docs/configuration.md](../configuration.md)

After installing the plugin, save your proxy URL and API key with `magpie plugin login litellm`. The target URL is resolved dynamically on every call and supports saved sign-in settings, environment variables, and a compound key format.

## Installation

Magpie runs plugins on Bun (downloaded by Magpie; tested on Bun 1.4.2). All three install sources work; npm and GitHub installs pull in the runtime dependency `zod` automatically.

```bash
# Option A: npm (standard use)
magpie plugin add magpie-provider-litellm

# Option B: GitHub
magpie plugin add github:et84121/magpie-provider-litellm

# Option C: local directory (development or debugging)
magpie plugin add /path/to/magpie-provider-litellm

# Check installed plugins
magpie plugin
```

## Sign-in and actual behavior

Running the sign-in command prompts for two fields:

```bash
magpie plugin login litellm
```

1. **LiteLLM Base URL**: for example `http://127.0.0.1:4000` or `https://litellm.internal.example.com`. Leaving it blank defaults to `http://127.0.0.1:4000`; non-empty values are checked with `new URL(...)`. With or without `/v1` works.
2. **LiteLLM API Key**: a LiteLLM Virtual Key or Master Key (placeholder `sk-...`).

Two sign-in behaviors to know (verified):

- **No network request or key validation**: the plugin declares no `authorize` function, so Magpie stores `baseURL` in `auth.metadata.baseURL` and the secret in `auth.key` as-is. An invalid key still reports as signed in.
- **Deferred discovery and verification**: models are fetched on the next Magpie read (`magpie models`, `magpie plugin`, `magpie provider test`); a successful fetch replaces the model list, while a failed one keeps the previous list. Verify the key with a first request or `magpie quota`.

## Base URL resolution order

All three hooks — `loader` (model calls), `usage` (budget reads), and `models` (discovery) — share `resolveConnection`, evaluated on every call from highest to lowest priority:

| Priority | Source | Notes |
| --- | --- | --- |
| 1 | Compound key (`auth.key`) | Pastes "URL + delimiter + key" in the API key field; overrides all other URL settings. |
| 2 | Saved `auth.metadata.baseURL` | Entered during `magpie plugin login litellm`; whitespace-only counts as unset. |
| 3 | Environment variable `LITELLM_BASE_URL` | Read on every call; whitespace-only counts as unset. |
| 4 | Built-in default | `http://127.0.0.1:4000`. |

### Compound key format

Useful when switching proxies quickly or supplying both URL and key in a single field. The string must start with `http://` or `https://`, followed by a delimiter and the key:

```text
https://litellm.internal.example.com sk-xxxxxxxx
```

- **Supported delimiters**: whitespace (one or more spaces), comma `,`, `#`, or `|`.
- **Safe fallback**: only strings starting with `http://` or `https://` are split. A plain key containing `http` in the middle is kept intact (whitespace trimmed at both ends).

### Path normalization (with or without `/v1`)

After trimming whitespace and trailing slashes, the URL is normalized per endpoint type:

- **Management endpoints (`getManagementBase`)**: strips a trailing `/v1` when present; used for `/model/info`, `/key/info`, `/user/info`, and `/team/info`.
- **Model API endpoints (`getApiBase`)**: appends `/v1` if not already ending with `/v1`; used for `/v1/models`, `/v1/messages`, `/v1/responses`, and `/v1/chat/completions`.

## Auth and source headers

Headers differ by request type so LiteLLM virtual keys are accepted on Anthropic routes without unnecessary headers on management endpoints:

| Request type | Injected headers | Notes |
| --- | --- | --- |
| Model calls (`auth.loader` `fetch`) | `Authorization: Bearer <KEY>`, `x-api-key: <KEY>`, `x-litellm-source: magpie` | Keeps `Request` headers and overlays `init.headers`; sets both auth headers whenever `apiKey` is non-empty. |
| Anthropic Messages calls | `anthropic-version: 2023-06-01` | Added when the URL pathname contains a `messages` path segment (e.g. `/v1/messages`, `/v1/messages/count_tokens`) and `anthropic-version` is not already set. |
| Discovery and quota reads | `Authorization: Bearer <KEY>` | `/model/info`, `/v1/models`, `/key/info`, `/user/info`, and `/team/info` send `Authorization` only. |

See [401, 429 and session tracking](errors.md) for `x-litellm-session-id`.

## Verification and coding agents

Use three commands after signing in to inspect models, connectivity, and budgets:

```bash
# List discovered models as litellm/<model_name>
magpie models

# Test connectivity and protocol (<model_name> is a model on your LiteLLM)
magpie provider test litellm <model_name>

# View multi-layer budgets and spend
magpie quota
```

Assign `litellm/<model_name>` in your coding agent:

- **Claude Code**: use `litellm/<claude model>` on the Anthropic Messages route (verified).
- **Codex**: select `litellm/<model_name>` in Magpie (not tested end-to-end).
- **OpenCode**: select `litellm/<model_name>` in `opencode.json` or the UI (not tested end-to-end).
