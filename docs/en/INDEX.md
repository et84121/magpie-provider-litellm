# Documentation index

繁體中文：[docs/INDEX.md](../INDEX.md)

This directory documents configuration, runtime behavior, release workflow, and verification coverage for `magpie-provider-litellm`. For installation and a quick overview, see [README.md](../../README.md) (Traditional Chinese: [README.zh-TW.md](../../README.zh-TW.md)).

| Document | Contents |
| --- | --- |
| [configuration.md](configuration.md) | Installation methods, sign-in behavior, Base URL resolution order, compound key format, header injection, coding agent setup |
| [models.md](models.md) | Native protocol routing, `/model/info` → `/v1/models` discovery ladder, non-chat filtering, decision models, limit fallbacks, `models.dev` cache |
| [quota.md](quota.md) | Key, User, Team, and Team member budgets, multi-window and per-model caps, `aside` and `span` semantics, balance math, failure behavior |
| [errors.md](errors.md) | 401 `X-Magpie-Sign-In` decision order, 429 enrichment, 64 KiB / 250 ms bounded reads, `x-litellm-session-id` |
| [releasing.md](releasing.md) | Local checks and CI, tag-driven publishing, bootstrap `NPM_TOKEN` vs OIDC Trusted Publisher, user-side signature verification |
| [verification.md](verification.md) | Isolated environment test matrix, unverified or unit-test-only areas, Bun runtime differences |
