# 預算與 Quota 監控

English: [docs/en/quota.md](en/quota.md)

外掛實作 Magpie 的 `auth.usage` Hook，用 Virtual Key 查詢 LiteLLM 各層級預算並轉為 Magpie Quota 視窗與剩餘額度（balance），可在 Magpie 桌面端 Quota 卡片與 `magpie quota` 檢視。

## 查詢流程與支援層級

外掛先呼叫 `/key/info` 取得金鑰資訊與 `user_id`／`team_id`，再平行查詢 `/user/info` 與 `/team/info`（共用 10 秒逾時，只帶 `Authorization: Bearer <KEY>`）。

| 層級 | 資料來源 | 查詢條件 | 是否擋請求 | 展開內容 |
| --- | --- | --- | --- | --- |
| Key | `/key/info` | 一律查詢 | 是 | 主上限（`max_budget` + `budget_duration`）、多視窗（`budget_limits`）、單模型額度（`model_max_budget_usage`）、TPM 資訊。 |
| User | `/user/info?user_id=...` | `key.user_id` 非空 | 個人金鑰為是；團隊金鑰為否 | 個人主上限、多視窗與單模型額度。團隊金鑰下標示「（團隊金鑰不計）」與 `aside: true`，不計入剩餘額度。 |
| Team | `/team/info?team_id=...` | `key.team_id` 非空 | 是 | 團隊主上限、多視窗、單模型額度、TPM 資訊。 |
| Team 成員 | `/team/info` 的 `team_memberships` 與團隊預設 | `team_id` 與 `user_id` 皆非空 | 是 | 成員有效預算（見下方規則）；若成員與團隊都沒有設定則不顯示。 |

### Team 成員有效預算規則

比照 LiteLLM 的 `resolve_effective_team_member_budget`，依序決定成員層採用哪一份預算表：

1. **成員個別上限優先**：`team_memberships` 中對應 `user_id` 的 `litellm_budget_table.max_budget` 只要是數字（**包含 `0`**）即採用。
2. **團隊預設成員上限**：優先讀取 `/team/info` 的 `team_member_budget_table`（`max_budget > 0`），其次相容平坦欄位 `team_member_budget`（`> 0`）與 `team_member_budget_duration`。
3. **僅有多視窗的成員**：前兩者皆無時，若成員自己的 `litellm_budget_table.budget_limits` 為非空陣列，仍列出這些視窗。
4. **皆無設定**：不顯示 Team 成員層。

### 單模型額度（`model_max_budget_usage`）

外掛收集所有會擋請求層級（Key、非團隊金鑰的 User、Team、Team 成員）的 `model_max_budget_usage`，合併為單一列「`模型額度`」字串摘要（以 `；` 分隔），不展開成多條進度條。單筆格式錯誤會略過並於摘要註記「部分模型額度格式錯誤，已略過」。

## 週期顯示、`span` 與 `aside` 語意

外掛把 LiteLLM 的週期轉為中文標籤，並以 `span` 與 `aside` 讓 Magpie 區分「會擋請求的額度」與「純資訊」。

- **週期格式（`formatPeriod`）**：`1h` 每小時、`24h`／`1d` 每日、`7d`／`1w` 每週、`30d`／`1mo` 每月、`365d`／`12mo` 每年、`<N>mo` 顯示「每 N 個月」、其他格式顯示「每 `<duration>`」。
- **`span`（週期秒數）**：僅對固定長度單位（`s`、`m`、`h`、`d`、`w`）計算並寫入 `span`。日曆月（`mo`）沒有固定秒數，不帶 `span`。
- **`aside: true`（僅展示、不擋請求、不參與 Magpie 路由）**：套用於下列視窗：
  - 團隊金鑰下的 User 層（「`（團隊金鑰不計）`」）。
  - 無上限層級的花費列（「`累計花費`」或「`<週期> 花費`」，只在花費 `> 0` 或用量未取得時顯示；若 Key 層只有 `budget_limits` 而無主 `max_budget`，也會補一列 Key 總花費）。此類列不寫入 `amount`，避免 Magpie 顯示誤導性的 `0%`。
  - Key 與 Team 的 TPM 設定上限列（「`LiteLLM Key TPM 設定上限`」、「`LiteLLM Team TPM 設定上限`」，僅在 `tpm_limit` 為正整數時顯示）。這是靜態設定值，不是即時剩餘量。
- **視窗排序**：會擋請求的上限優先（依已用百分比由高到低）→ 團隊金鑰不計與讀取失敗提醒 → 花費資訊、TPM 與「`模型額度`」。

## 剩餘額度（`balance`）計算

`balance` 永遠顯示「最先會擋住請求的那一個上限」的剩餘金額，並標明來源層級，例如 `$61.92（Key · 每週）`：

- **取最小值**：在所有會擋請求的上限中，取剩餘金額 `max(0, max_budget - spend)` 最小者。`max_budget` 為 `0` 仍是有效上限（已用顯示 `100%`，剩餘 `$0.00`）。
- **用量未取得**：當某上限的 `spend` 或 `current_spend` 缺漏或格式錯誤時，不假設為 `0`，視窗顯示 `$<limit> 上限（用量未取得）`，並以 `limit` 本身作為剩餘額度的上界。
- **「最多」前綴**：只要有任一個會擋請求的上限用量未取得，或有任一個會擋請求的層級／條目讀取失敗，`balance` 前面一律加上「`最多 `」（例如 `最多 $61.92（Key · 每週）`），提醒這只是上界。
- **沒有任何可用上限時**：若有層級讀取失敗，回傳 `剩餘額度未知（部分預算讀取失敗）`；否則回傳 `$<keySpend> spent`（或 `用量未取得`）。

## 讀取失敗的表現

外掛不假裝不完整的資料是完整的，依失敗範圍顯示明確提示：

| 失敗情境 | 介面表現 | 對 `balance` 的影響 |
| --- | --- | --- |
| `/key/info` 失敗或格式錯誤 | 清空視窗並回傳 `error: "無法取得 LiteLLM 金鑰資訊"` | 無 `balance` |
| 個人金鑰的 `/user/info` 失敗 | 列出「`User（讀取失敗）`」視窗 | 加上「`最多 `」前綴 |
| 團隊金鑰的 `/user/info` 失敗 | 忽略（團隊金鑰不套用個人預算） | 無影響 |
| `/team/info` 失敗 | 列出「`Team（讀取失敗）`」；若有 `user_id` 亦列出「`Team 成員（讀取失敗）`」 | 加上「`最多 `」前綴 |
| `team_memberships` 或成員列格式錯誤 | 列出「`Team 成員（讀取失敗）`」 | 加上「`最多 `」前綴 |
| 任一會擋請求層的 `budget_limits` 部分格式錯誤 | 其餘有效視窗照常顯示，另加「`<層級>（部分視窗讀取失敗）`」 | 加上「`最多 `」前綴 |
