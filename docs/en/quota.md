# Quota and multi-layer budgets

繁體中文：[docs/quota.md](../quota.md)

The plugin implements Magpie's `auth.usage` hook, querying LiteLLM budgets with a virtual key and rendering them as Magpie Quota windows and remaining balance in both the desktop Quota card and `magpie quota`.

## Query flow and budget layers

The plugin calls `/key/info` first to retrieve key budgets along with `user_id` and `team_id`, then fetches `/user/info` and `/team/info` in parallel (shared 10-second timeout, `Authorization: Bearer <KEY>` only).

| Layer | Endpoint | Queried when | Blocks requests | Displayed items |
| --- | --- | --- | --- | --- |
| Key | `/key/info` | Always | Yes | Main cap (`max_budget` + `budget_duration`), multi-windows (`budget_limits`), per-model caps (`model_max_budget_usage`), TPM info. |
| User | `/user/info?user_id=...` | `key.user_id` is set | Personal key: yes; team key: no | Personal main cap, multi-windows, per-model caps. Under a team key, labeled `（團隊金鑰不計）` with `aside: true` and excluded from balance. |
| Team | `/team/info?team_id=...` | `key.team_id` is set | Yes | Team main cap, multi-windows, per-model caps, TPM info. |
| Team member | `team_memberships` and team defaults in `/team/info` | Both `team_id` and `user_id` are set | Yes | Effective member budget (rules below); omitted if neither member nor team sets one. |

### Effective team member budget

Matching LiteLLM's `resolve_effective_team_member_budget`, the member layer resolves in this order:

1. **Member's own cap first**: `litellm_budget_table.max_budget` for this `user_id` in `team_memberships` whenever it is a number (**including `0`**).
2. **Team default member cap**: prefers `team_member_budget_table` (`max_budget > 0`) in `/team/info`, falling back to flat `team_member_budget` (`> 0`) and `team_member_budget_duration`.
3. **Member multi-windows only**: if neither cap exists, still renders the member's `litellm_budget_table.budget_limits` when it is a non-empty array.
4. **None configured**: no Team member window is shown.

### Per-model caps (`model_max_budget_usage`)

Per-model limits from all enforced layers (Key, personal User, Team, Team member) are combined into a single `"模型額度"` summary window joined by `；` rather than separate progress bars. Malformed entries are skipped and noted in the summary.

## Period labels, `span`, and `aside` semantics

LiteLLM durations are formatted in Chinese and annotated with `span` and `aside` so Magpie separates blocking caps from informational rows.

- **Period labels (`formatPeriod`)**: `1h` 每小時, `24h`/`1d` 每日, `7d`/`1w` 每週, `30d`/`1mo` 每月, `365d`/`12mo` 每年, `<N>mo` `每 N 個月`, and any other duration `每 <duration>`.
- **`span` (period in seconds)**: set only for fixed-length units (`s`, `m`, `h`, `d`, `w`). Calendar months (`mo`) have no fixed length and omit `span`.
- **`aside: true` (informational only, never blocks, ignored by Magpie routing)**: applied to:
  - Team-key User windows (`（團隊金鑰不計）`).
  - Spend-only rows (`累計花費` or `<period> 花費`, shown when a layer has no cap and spend is `> 0` or unknown; also added for Key when only `budget_limits` exist without a main `max_budget`). These omit `amount` so Magpie does not render a misleading `0%`.
  - Key and Team TPM rows (`LiteLLM Key TPM 設定上限`, `LiteLLM Team TPM 設定上限`), shown when `tpm_limit` is a positive safe integer. These are configured limits, not live remainders.
- **Window sort order**: blocking caps first (sorted by usage % descending) → non-blocking team-key User windows and failure alerts → spend info, TPM rows, and `"模型額度"`.

## Balance calculation

`balance` reports the smallest remaining amount among blocking caps — the cap that will stop requests first — together with its layer name (for example `$61.92（Key · 每週）`):

- **Tightest cap wins**: compares `max(0, max_budget - spend)` across all blocking caps. `max_budget: 0` is a real blocking cap (`used: 100%`, remaining `$0.00`).
- **Unknown usage**: when `spend` or `current_spend` is missing or malformed, it is never treated as `0`; the window displays `$<limit> 上限（用量未取得）` and uses `limit` as the upper bound.
- **`最多 ` prefix**: whenever any blocking cap has unknown usage, or any enforced layer or `budget_limits` entry failed to load, `balance` is prefixed with `最多 ` (upper bound).
- **No blocking caps**: returns `剩餘額度未知（部分預算讀取失敗）` if an enforced layer failed; otherwise `$<keySpend> spent` (or `用量未取得`).

## Failure behavior

Incomplete data is surfaced explicitly instead of silently presenting a partial budget as complete:

| Failure | Window output | Effect on `balance` |
| --- | --- | --- |
| `/key/info` fails or invalid JSON | Empty windows with `error: "無法取得 LiteLLM 金鑰資訊"` | No `balance` |
| Personal key `/user/info` fails | Adds `User（讀取失敗）` | Prefixed with `最多 ` |
| Team key `/user/info` fails | Ignored (personal budget does not apply) | None |
| `/team/info` fails | Adds `Team（讀取失敗）`, plus `Team 成員（讀取失敗）` when `user_id` is set | Prefixed with `最多 ` |
| Malformed `team_memberships` or member row | Adds `Team 成員（讀取失敗）` | Prefixed with `最多 ` |
| Malformed `budget_limits` entry in an enforced layer | Valid windows still render; adds `<layer>（部分視窗讀取失敗）` | Prefixed with `最多 ` |
