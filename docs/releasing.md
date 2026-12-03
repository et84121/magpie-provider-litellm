# 發佈與簽章驗證

English: [docs/en/releasing.md](en/releasing.md)

所有正式版本只由 GitHub Actions 打包並發佈，絕不在本機執行 `npm publish`，確保 npm 的 Sigstore provenance 與 GitHub build attestation 都可追溯到 CI 的 OIDC 身分。

## 本地開發檢查與 CI

推送 tag 前，可先在本機執行與 `.github/workflows/ci.yml` 相同的檢查（CI 使用 `ubuntu-latest` 與 Bun `1.4.5`）：

```bash
bun install --frozen-lockfile
bun check
bun run lint
bun fmt --check src tests
bun test
```

## Tag 觸發發佈流程

更新 `package.json` 版本後，推送對應的 `v*` tag 即可觸發 `.github/workflows/publish.yml`：

```bash
git tag v0.1.2 && git push origin v0.1.2
```

Workflow 依序執行三個 Job（同一個 tag 使用 `publish-<ref>` concurrency group，不中斷進行中的發佈）：

1. **`ci`**：呼叫 `ci.yml`（`bun check`、lint、fmt、test），任一項失敗即中止。
2. **`publish`**（Node 24）：
   - 檢查 npm CLI 版本至少為 `11.5.1`（Trusted Publishing 最低需求）。
   - 核對 tag（`v<version>`）與 `package.json` 的 `version` 一致。
   - 執行 `npm pack --pack-destination dist` 產出 tarball。
   - 使用 `actions/attest-build-provenance@v4` 為 `dist/*.tgz` 建立 GitHub build provenance（供 `gh attestation verify` 驗證）。
   - 查詢 `https://registry.npmjs.org/magpie-provider-litellm/<version>`：若同版本已存在於 npm 就跳過發佈（回傳 0），讓整個 run 可安全重跑。
   - 若尚未存在，執行 `npm publish ./dist/*.tgz --provenance --access public`（有設 `NPM_TOKEN` 才寫入 `~/.npmrc`，否則自動走 OIDC）。
   - 上傳 tarball 為 workflow artifact，並在尚未建立時以 `gh release create` 建立 GitHub Release 並附上 tarball。
3. **`verify`**：
   - 輪詢 npm registry（最多 72 次、每次間隔 5 秒），確認 `dist.attestations.url` 已出現。
   - 在暫存目錄執行 `npm install --ignore-scripts magpie-provider-litellm@<version>`，並重試 `npm audit signatures`（最多 10 次、每次間隔 15 秒，涵蓋 npm 索引 attestation 的延遲）。
   - 從 npm 抓回發佈後的 tarball（`npm pack magpie-provider-litellm@<version>`），以 `gh attestation verify` 確認其 digest 與 GitHub attestation 一致。

若要對已發佈版本單獨重跑驗證（不重新跑 `ci` 與 `publish`）：

```bash
gh workflow run publish.yml -f version=0.1.2
```

## Bootstrap 與切換至 Trusted Publisher（無長期 token）

套件首次上架前，npm 上還沒有項目可綁定 Trusted Publisher，因此發佈流程分兩階段；同一份 `publish.yml` 同時支援兩者（沒有 `NPM_TOKEN` 時 npm CLI 自動改走 OIDC）。

### 第一階段：首次發佈（`0.1.0` 已完成）

1. 在 npmjs.com 建立短期 Granular Access Token：Packages 選 All packages、權限 Read and write，並**勾選 bypass 2FA**（等同 Classic automation token；未勾選時 CI 會因 `EOTP` 失敗）。
2. 將 token 存為 GitHub repo secret `NPM_TOKEN`。
3. 推送 tag 觸發初次發佈。

> npm 已宣布 2027 年 1 月起，bypass-2FA token 不能再直接 publish，只能 stage 後由維護者以 2FA 核准（[官方公告](https://github.blog/changelog/2026-07-31-restricting-npm-bypass-2fa-granular-access-tokens/)）。屆時首次 bootstrap 需改走 staged publishing，或在具備 2FA 的環境完成首次發佈。

### 第二階段：OIDC Trusted Publisher（自 `0.1.1` 起已啟用）

1. 前往 npmjs.com → 套件 → Settings → Trusted Publisher → GitHub Actions：
   - Organization or user：`et84121`
   - Repository：`magpie-provider-litellm`
   - Workflow filename：`publish.yml`
   - 勾選 Allow `npm publish`
2. 從 GitHub repo secrets 刪除 `NPM_TOKEN`。
3. 在套件 Settings → Publishing access 改為「Require two-factor authentication and disallow tokens」。

目前 `NPM_TOKEN` 已從 repo secrets 移除，發佈僅透過 OIDC 進行。

## 使用者端驗證簽章

安裝或下載後，可用以下指令自行驗證套件來源與簽章：

```bash
# 查看 npm 上的 provenance attestation 連結
npm view magpie-provider-litellm dist.attestations.url

# 安裝後驗證 registry 簽章與 attestation
npm audit signatures

# 驗證 GitHub Release 附帶 tarball 的 build attestation
gh attestation verify magpie-provider-litellm-<version>.tgz --repo et84121/magpie-provider-litellm
```
