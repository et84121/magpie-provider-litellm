# magpie-provider-litellm

[English](README.md) | [繁體中文](README.zh-TW.md) | 简体中文

Magpie 原生 LiteLLM Proxy 插件。

让 AI Coding Agent（Claude Code、Codex、OpenCode 等）通过 [Magpie](https://usemagpie.ai/) 使用自建或托管的 [LiteLLM](https://docs.litellm.ai/) 代理，支持**原生模型协议路由**、**动态模型发现**与**用量预算监控**。

---

## 核心特性

### 1. 原生协议路由

- 按模型族系选择协议：
  - Claude 系列（`claude*`）：`@ai-sdk/anthropic`，调用 `/v1/messages`。
  - OpenAI Responses 族系（按 `isOpenAIResponsesFamily` 判定）：`@ai-sdk/openai`，调用 `/v1/responses`。
  - 其余对话模型（DeepSeek、Qwen、Llama 等）：`@ai-sdk/openai-compatible`，调用 `/v1/chat/completions`。
- 走 Anthropic 路由时，请求若没有 `anthropic-version`，插件补上 `2023-06-01`。

### 2. 动态模型发现

- 首选：查询 LiteLLM `/model/info`，读取上下文窗口、输出上限、定价（每百万 Token，含缓存读取／写入单价）、Tool Call、Reasoning、Vision 与 PDF 输入支持；Vision 或 PDF 任一支持即打开 `attachment`。
- 其次：`/model/info` 不可用时改查 `/v1/models`。
- 规则（权威性由强到弱）：
  - `/model/info` 传输失败、非 2xx、非 JSON、信封格式不符，或没有任何可用行（全是损坏或 wildcard 行）→ 改查 `/v1/models`。
  - 信封合法且 `data: []` → 权威的空列表，清空模型，**不再降级**到 `/v1/models`。
  - 有可用行 → 权威结果。即使全是非对话模型，也**不会**从 `/v1/models` 补回（避免把 embedding 误当成对话模型）。
  - 两个端点都不可用 → 保留 Magpie 已有的模型列表。
- 非对话模型（`model_info.mode` 为 `embedding`、`image_generation`、`audio_transcription`、`audio_speech`、`ocr`、`realtime`、`rerank`、`moderation`、`extraction`、`completion`）会被跳过；其他或缺失的 mode 仍视为对话模型，不按模型名猜测。
- 决策模型（`decides`）只认 `mode` 为 `evaluation`／`decisions`，或没有 mode 时名称为 `Decision-1`；有明确的其他 mode 时不按名称判定。Magpie 会把这些模型列为路由组的分类器，而不是普通对话模型。分类请求直接转发到 [LiteLLM 原生的 `POST /v1/systemone`](https://docs.litellm.ai/docs/decisions)，需要使用支持该端点与模型的 LiteLLM 版本。
- **wire model ID 一律是 LiteLLM 的 `model_name`**：调用与 key／team 的 models 白名单都比对它。`litellm_params.model`（上游部署名）只用来查外部上限与目录，**不会发给 proxy**。
- 上限来源：LiteLLM 明确数值优先；缺失时查 models.dev 目录；仍缺输出上限时使用兜底值 4096，并在终端警告。
- models.dev 目录缓存在 `~/.cache/magpie-provider-litellm/models-dev.json`，TTL 24 小时。缓存损坏或形状不符会重新下载；下载失败时保留已有的有效缓存（即使已过期），不覆盖。

### 3. 认证请求头补全

- 模型调用请求（经插件 loader 的 `fetch`）同时注入 `Authorization: Bearer <KEY>` 与 `x-api-key: <KEY>`，并带 `x-litellm-source: magpie`，避免 LiteLLM Virtual Key 在 Anthropic 路由因请求头不一致被拒绝。
- 模型发现与 quota 查询只带 `Authorization`。

### 4. Magpie Quota 预算与花费监控

- 实现 Magpie 原生的 `auth.usage` Hook，同时查询 LiteLLM `/key/info`、`/user/info`、`/team/info`，把各层预算展开为 Magpie 窗口。
- 支持的层级（用 virtual key 即可读取）：
  - **Key**：总额上限（`max_budget` + `budget_duration`）、多窗口（`budget_limits`）、单模型上限（`model_max_budget`，以字符串摘要显示）。
  - **User**：个人上限（`max_budget` + `budget_duration`）。
  - **Team**：仅当密钥属于 team（`team_id`）时查询团队上限。
  - **Team member**：成员个别上限（`team_memberships` 的 `litellm_budget_table.max_budget`）优先，没有则套团队默认（优先读 `/team/info` 的 `team_member_budget_table`，兼容扁平字段 `team_member_budget`）；两者都没有就不显示。
- 周期名称随界面语言：`1h` 每小时、`24h`／`1d` 每日、`7d` 每周、`30d`／`1mo` 每月、`12mo` 每年。
- 团队密钥不套用个人（User）预算：该层标注「（团队密钥不计）」、设为 `aside`（仅展示，不拦截请求），且不计入剩余额度。
- 剩余额度（balance）以剩余金额最少、会拦截请求的上限为准，并标明是哪一层。上限用量读不到时，以上限为上界。
- 任一层读取失败会列出「（读取失败）」窗口、不计入剩余额度，且 balance 前面加「最多」，表示它只是上界。团队密钥的 User 层失败不影响结果。
- 每个上限窗口带 `span`（周期秒数）；不拦截请求的信息行带 `aside: true`。
- 在 Magpie 桌面端 Quota 卡片与 `magpie quota` 命令行查看。
- 团队与密钥的 TPM（每分钟 token 上限）会列在账号 Quota 卡片上。这些数字不是实时剩余量，也不参与 Magpie 路由。

### 5. 401、429 与会话跟踪

- **401**：只有确认的 key 失效才标记 `X-Magpie-Sign-In: expired`，触发 Magpie 换号轮询。判定优先级：
  1. LiteLLM 错误类型为 `expired_key` 或 `token_not_found_in_db` → `expired`。`auth_error` 是兜底类型（预算预扣失败等也会用），不单独作为证据。
  2. 上游供应商错误（`<Provider>Exception -`）→ 无法判定，`kept`，不标记用户账号。
  3. 明确的「invalid／expired／blocked … key」字样 → `expired`（即使同一条消息也提到模型）。
  4. 模型不被提供（如 `model_not_found`）→ `kept`。
  5. 其余、内文为空、不可读、超过 64 KiB，或读取超过 250 毫秒 → `kept`。
  - 401 的原始内文与状态保持不变；重新包装时移除过时的 `content-length`、`content-encoding`。
- **429**：有明确证据时，在 `error.message` 后补上限流来源与维度（RPM／TPM／并发等），并说明服务器建议的重试秒数。判定来源包括 gateway 限流（`rate_limit_type`／`rate_limited_by` 请求头，或 `Rate limit exceeded for` 前缀）、上游供应商、部署冷却与预算路由。内文超过 64 KiB、读取超过 250 毫秒，或无法解析时原样转发。保留原始 `Retry-After`。插件不自动重试，故障转移交由 Magpie。
- **会话**：`chat.headers` Hook 会把 Magpie 的 `sessionID` 注入 `x-litellm-session-id`（仅限此 provider）。

### 6. 界面语言

发给 Magpie 的文字（窗口名称、`display`、`balance` 与 error）会使用用户的语言：支持英文、繁体中文与简体中文。

- 判定顺序，由强到弱：
  1. Magpie 传给 `usage` hook 的 `locale`。Magpie 的 plugin API 目前还没有，插件已经先读好，等它上线就自动接手。
  2. `MAGPIE_LANG`：插件自己的覆盖，适合终端、脚本与测试，例如：`MAGPIE_LANG=zh-CN magpie quota`。
  3. `LC_ALL`、`LC_MESSAGES`、`LANG`：标准 POSIX 变量，也是 `magpie quota` 真正看得到的那一组。
- 认得的写法：`zh_TW.UTF-8`、`zh-TW`、`zh-Hant-HK`、`zh_CN`、`zh-Hans`、`en_US.UTF-8` 等。只有 `zh` 而没有地区时视为繁体中文。
- 看不懂的值（`C`、`POSIX`、`fr_FR` 等）一律退回英文，不给半套翻译的卡片。
- 字典在 `src/budget-strings.ts`；加一个语言就是多一组条目，漏翻的字符串会由类型检查指出来。

---

## 安装方式

Magpie 的插件运行环境为 Bun（实测版本 1.4.2，由 Magpie 自行下载）。

```bash
# 方式 A：npm
magpie plugin add magpie-provider-litellm

# 方式 B：GitHub 来源
magpie plugin add github:et84121/magpie-provider-litellm

# 方式 C：本地目录（开发／调试）
magpie plugin add /path/to/magpie-provider-litellm

# 查看安装状态
magpie plugin
```

Git 与 npm 安装都会一并安装运行时依赖 `zod`。

---

## 配置与登录

```bash
magpie plugin login litellm
```

1. **LiteLLM Base URL**：例如 `http://127.0.0.1:4000` 或 `https://litellm.internal.example.com`，留空使用默认 `http://127.0.0.1:4000`。含或不含 `/v1` 均可。
2. **LiteLLM API Key**：Virtual Key 或 Master Key。

登录行为（已实测）：

- 登录本身**不会发出任何请求，也不校验密钥**；输入后直接保存，错误的密钥同样显示「signed in」。
- 模型列表在之后的 Magpie 读取时发现（例如 `magpie models`、`magpie plugin`、`magpie provider test`），发现成功才会更新为 LiteLLM 的模型；失败时保留已有列表。密钥是否有效要由第一次请求或 `magpie quota` 确认。

Base URL 优先级（每次调用时解析）：

1. Key 字段的复合格式 `https://host <key>`（分隔符可为空格、逗号、`#` 或 `|`）。
2. 登录时保存的 Base URL。
3. 环境变量 `LITELLM_BASE_URL`。
4. 默认 `http://127.0.0.1:4000`。

---

## 验证与使用

```bash
# 列出模型（以 litellm/<model_name> 形式）
magpie models

# 测试连接与协议（<model> 换成 LiteLLM 上的模型名）
magpie provider test litellm <model>

# 查看 LiteLLM 额度与花费
magpie quota
```

---

## 在 Coding Agents 中使用

登录完成后，LiteLLM 上的模型以 `litellm/<model_name>` 形式出现，可指派给 Agent：

- **Claude Code**：`litellm/<claude 模型名>`，走 Anthropic Messages 路由。
- **Codex**：在 Magpie 切换为 `litellm/<model-name>`。（未实测。）
- **OpenCode**：在 `opencode.json` 或界面中选用 `litellm/<model-name>`。（未实测。）

---

## 本地测试

```bash
cd /path/to/magpie-provider-litellm
bun install --frozen-lockfile
bun check
bun run lint
bun fmt --check src tests
bun test
```

CI 使用 Bun 1.4.5（见 `.github/workflows`）。

---

## 发布与签名验证

发布只从 GitHub Actions 进行，不在本机执行 `npm publish`：签名与 provenance 只承认 CI 的 OIDC 身份，本机发布的产物没有可验证的来源。

```bash
git tag v0.1.0 && git push origin v0.1.0
```

Tag 推上去后 `.github/workflows/publish.yml` 依次执行：

0. `npm publish` 前先查 npm 是否已有同版本；有就跳过发布，让整个 run 可以重跑。
1. 调用 `ci.yml`（`bun check`、lint、fmt、test），失败就停。
2. 检查 tag 与 `package.json` 版本一致，`npm pack` 产出 tarball。
3. `actions/attest-build-provenance` 为 tarball 建立 GitHub build provenance（`gh attestation verify` 可验）。
4. `npm publish <tarball> --provenance`：npm 以 Sigstore 产生 provenance attestation，记录 repo、commit、workflow。
5. 建立 GitHub Release 并附上 tarball。
6. `verify` job 反向验证：npm 上有 attestation、`npm audit signatures` 通过、从 npm 取回的 tarball 与 GitHub attestation 的 digest 一致。

`gh workflow run publish.yml -f version=X` 只重跑上述验证，用于已发布的版本。

### 第一次发布（bootstrap）

npm 上还没有这个包时，无法在 npmjs.com 先设置 trusted publisher，因此第一次需要短期的 `NPM_TOKEN`：

1. 建 token。包还不存在，granular token 没办法预先指定它，所以 Packages 选 All packages、权限 Read and write，**必须勾选 bypass 2FA**（等同 Classic 的 Automation token）。没勾的话 CI 会停在 `EOTP`。
2. 存成 repo secret `NPM_TOKEN`。
3. 推 tag 发布。

`0.1.0` 就是这样发的。从 `0.1.1` 起 trusted publisher 已生效，`NPM_TOKEN` 已从 repo secret 删除，发布只有 OIDC 一条路。

> npm 已宣布 2027 年 1 月起，bypass 2FA token 不能再直接 publish，只能 stage 后由 maintainer 用 2FA 批准（[公告](https://github.blog/changelog/2026-07-31-restricting-npm-bypass-2fa-granular-access-tokens/)）。那之后 bootstrap 要改走 staged publishing，或先在有 2FA 的环境做一次首次发布。

### 之后（不需要任何长期 token）

1. npmjs.com → 包 → Settings → Trusted Publisher → GitHub Actions：
   - Organization or user：`et84121`
   - Repository：`magpie-provider-litellm`
   - Workflow filename：`publish.yml`
   - 勾选 Allow `npm publish`
2. 删掉 `NPM_TOKEN` secret。
3. 包 Settings → Publishing access 改为「Require two-factor authentication and disallow tokens」。

同一个 workflow 两阶段都适用：没有 `NPM_TOKEN` 时 npm CLI 自动改用 OIDC。

### 用户如何验证

```bash
# npm 上的 provenance attestation
npm view magpie-provider-litellm dist.attestations.url

# 安装后验证 registry 签名与 attestation
npm audit signatures

# GitHub 端的 build attestation（对 Release 附的 tarball）
gh attestation verify magpie-provider-litellm-0.1.1.tgz --repo et84121/magpie-provider-litellm
```

---

## 验证状态

只列已实际验证的项；其余以代码与单元测试为准，并明确标注。

### 已在隔离环境实测（Magpie CLI + 假 LiteLLM 服务器）

测试环境：

- Magpie CLI 0.1.4584；插件 host 运行环境 Bun 1.4.2（由 Magpie 下载）。
- 以 `HOME`、`XDG_CONFIG_HOME`、`XDG_CACHE_HOME`、`XDG_DATA_HOME` 指向临时目录，不影响用户的 Magpie 配置、数据与后台进程。
- 假 LiteLLM 服务器绑定 `127.0.0.1` 的随机端口，记录收到的请求头与 wire model ID。

| 项目                                                                | 结果                                                                                                                                                                      |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 本地目录安装（`magpie plugin add <path>`）                          | 通过                                                                                                                                                                      |
| npm tarball 安装（`npm pack` 解开后加载，只含 `files` 列出的文件）  | 通过；`zod@4.6.7` 由 Bun 安装后可加载，provider `litellm` 与 3 个默认模型正常                                                                                             |
| GitHub 来源安装（`github:et84121/magpie-provider-litellm`）         | 通过；`zod@4.6.7` 一并安装并可加载                                                                                                                                        |
| 模型发现（`/model/info`）；embedding 行被跳过                       | 通过                                                                                                                                                                      |
| Anthropic 协议（`/v1/messages`，含流式）经 Magpie CLI               | 通过；wire model 为 `model_name`，带 `x-api-key`、`anthropic-version: 2023-06-01`、`x-litellm-source: magpie`                                                             |
| OpenAI 兼容协议（`/v1/chat/completions`，含流式）经 Magpie CLI      | 通过                                                                                                                                                                      |
| OpenAI Responses（`/v1/responses`）                                 | 仅直接调用插件 loader 通过（含流式）。经 Magpie CLI 无法选用：`magpie model api … responses` 回报 litellm 没有 responses 端点，需在 Magpie 编辑器的 More endpoints 另外设置 |
| Quota（`magpie quota`）读取 `/key/info`、`/user/info`、`/team/info` | 通过                                                                                                                                                                      |
| 401 密钥失效（`auth_error` 类型）                                   | `X-Magpie-Sign-In: expired`                                                                                                                                               |
| 401 「invalid api key」字样                                         | `expired`                                                                                                                                                                 |
| 401 模型不可用（`model_not_found`）                                 | `X-Magpie-Sign-In: kept`                                                                                                                                                  |
| 401 内文无法判定（纯文本 `Unauthorized`）                           | `X-Magpie-Sign-In: kept`                                                                                                                                                  |
| 429 含 `Retry-After: 7`                                             | 状态与 `Retry-After` 保留；`error.message` 附上 RPM 说明与建议秒数                                                                                                        |

以上 401/429 结果来自直接调用插件 loader 的 wire 测试；Magpie CLI 的 `provider test` 同样显示 401 消息与 429 说明。

### 未验证或仅由单元测试覆盖

- **OpenCode 实际运行环境**：本机未安装 OpenCode，未测试。
- **npm 安装**（`magpie plugin add magpie-provider-litellm`）：已于 0.1.1 实测，provider `litellm` 与 3 个默认模型正常。
- **`x-litellm-session-id` 端到端**：Magpie CLI 的 `provider test` 不会带入 `sessionID`，未经 Magpie gateway 验证；由 `tests/plugin.test.ts` 覆盖 Hook 本身。
- **`LITELLM_BASE_URL` 与复合 key 格式**：由代码与单元测试覆盖，未在 Magpie 中实际验证。
- **401 判定规则调整（`auth_error` 不再单独判定 expired、新增 `blocked` 字样）**：上表的 wire 测试早于此调整，新规则只由 `tests/sign-in.test.ts` 与 `tests/fetch-interceptor.test.ts` 覆盖。
- **401 后 Magpie 账号的实际状态变化**（换号、标记需重新登录）：只验证了插件发出的请求头。

### 已知的运行环境差异

- 在 Bun 1.3.x 上先读 `res.body` 再 `clone()` 会让已整包收到的 401 内文变空；插件改为先 `clone()` 再读，本机 Bun 1.3.14、1.4.4 与 1.4.5 的单元测试皆确认内文完整。OpenCode 内嵌的 Bun 版本仍未实测。
- 插件使用 `Bun.file`、`Bun.write`（`src/limits.ts`），因此只能在 Bun 下运行。
