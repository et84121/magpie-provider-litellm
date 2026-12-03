# magpie-provider-litellm

[English](README.md) | [繁體中文](README.zh-TW.md) | 简体中文

[Magpie](https://usemagpie.ai/) 的原生 [LiteLLM](https://docs.litellm.ai/) 代理 Provider 插件。

让 Claude Code、Codex、OpenCode 等 Coding Agent 通过 Magpie 连上自建或托管的 LiteLLM 代理，不用手动维护模型列表、协议切换或认证请求头。插件会从代理发现模型、按模型族系切换原生协议、在 Magpie Quota 显示多层预算，并避免模型层面的 401 把健康账号误标为登录失效。

## 30 秒上手

```bash
# 1. 从 npm 安装
magpie plugin add magpie-provider-litellm

# 2. 保存代理地址（默认 http://127.0.0.1:4000，有无 /v1 均可）与 API Key
magpie plugin login litellm

# 3. 发现模型并测试一个
magpie models && magpie provider test litellm <model_name>
```

密钥错误会在登录时被拒绝。新账号在发现成功前没有任何模型。

## 支持功能

| 项目 | 行为 | 详细 |
| --- | --- | --- |
| 原生协议路由 | Claude 走 `/v1/messages`，OpenAI Responses 族系走 `/v1/responses`，其余对话模型走 `/v1/chat/completions` | [Models](docs/en/models.md) |
| 动态模型发现 | 优先 `/model/info`，不可用才退回 `/v1/models`；跳过非对话模型、合并同名部署、缺上限时查 `models.dev` | [Models](docs/en/models.md) |
| 决策模型 | 把 LiteLLM 的决策／评估模型交给 Magpie 的路由分类器，经 `/v1/systemone` | [Models](docs/en/models.md) |
| 多层预算 | Key、User、Team、Team 成员上限，单模型额度与 TPM 显示在 Quota 卡片 | [Quota](docs/en/quota.md) |
| 401 与 429 | 只有确认密钥失效才发送 `X-Magpie-Sign-In: expired`；429 补上限流来源与服务器建议等待，不自动重试 | [Errors](docs/en/errors.md) |
| 界面语言 | Quota 卡片文字随用户语言：英文、繁体中文、简体中文 | [Quota](docs/en/quota.md) |

## 限制

- **仅支持 Bun。** `src/limits.ts` 使用 `Bun.file` 与 `Bun.write`；Magpie 会自行提供 Bun。
- **OpenAI Responses 无法从 Magpie CLI 直接选择。** 插件 loader 支持 `/v1/responses`，但 `magpie model api … responses` 无法选取，需在编辑器的 More endpoints 设置。
- **OpenCode 与 Codex 未做端到端实测。** 已实测的是 Magpie CLI 与 Claude Code 路由。
- **决策模型需要代理支持 `/v1/systemone`**，且 LiteLLM 版本要提供该端点。

## 文档

完整规则与边界条件在 [`docs/`](docs/en/INDEX.md)（目前只有英文与繁体中文版）：

- [Configuration](docs/en/configuration.md) — 安装来源、Base URL 优先级、复合 key、请求头、Coding Agent 用法
- [Models and routing](docs/en/models.md) — 发现顺序、协议判定、上限来源与 `models.dev` 缓存、决策模型
- [Quota and budgets](docs/en/quota.md) — 四层预算、`aside` 与 `span`、剩余额度、界面语言
- [Errors and headers](docs/en/errors.md) — 401 判定顺序、429 提示、有界内文读取、session 头
- [Releasing](docs/en/releasing.md) — CI、tag 发布、OIDC Trusted Publisher、验证签名
- [Verification](docs/en/verification.md) — 已实测、未验证、Bun 执行环境差异

## 本地开发

```bash
bun install --frozen-lockfile
bun check && bun run lint && bun fmt --check src tests && bun test
```
