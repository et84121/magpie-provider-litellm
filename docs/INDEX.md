# 文件目錄

English: [docs/en/INDEX.md](en/INDEX.md)

本目錄依主題說明 `magpie-provider-litellm` 的設定方式、運作規則、發佈流程與實測狀態。快速安裝與總覽見 [README.zh-TW.md](../README.zh-TW.md)（英文版：[README.md](../README.md)）。

| 文件 | 涵蓋內容 |
| --- | --- |
| [configuration.md](configuration.md) | 安裝方式、登入行為、Base URL 四層優先序、複合 key 格式、標頭補全、Coding Agent 使用方式 |
| [models.md](models.md) | 原生協定路由、`/model/info` → `/v1/models` 探索階梯、非對話排除、決策模型、上限來源與 `models.dev` 快取 |
| [quota.md](quota.md) | Key／User／Team／Team 成員預算、多視窗與單模型額度、`aside` 與 `span` 語意、剩餘額度計算、失敗表現 |
| [errors.md](errors.md) | 401 `X-Magpie-Sign-In` 判定優先序、429 限流訊息補全、64 KiB／250 ms 有界讀取、`x-litellm-session-id` |
| [releasing.md](releasing.md) | 本地測試與 CI、tag 觸發發佈、bootstrap `NPM_TOKEN` 與 OIDC Trusted Publisher 切換、使用者端簽章驗證 |
| [verification.md](verification.md) | 隔離環境已實測清單、僅單元測試或未驗證項目、Bun 版本與執行環境差異 |
