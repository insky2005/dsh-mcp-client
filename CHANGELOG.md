# Changelog

本文件记录 `@insky2005/dsh-mcp-client` 的版本变化。更完整的配置与行为说明见 [README](./README.md) 和 [详细参考](./docs/reference.md)。

> 0.8.0 起，原 `/mcp-*` 命令统一为 `/mcp-connector <subcommand>`；历史版本中的旧命令名保留当时的记录。

## 0.8.0 — 2026-12-24

### 新增

- 初次连接失败也按 `reconnect` 策略进行有界指数退避重试；恢复后自动补注册工具。
- 监听 `credentials/reference-updated` / `credentials/record-updated`，凭据补齐或轮换后无需重载插件即可重连。
- 新增 `/mcp-connector reconnect <serverName>`：立即重试，重置重连预算，不主动启动浏览器授权。
- 补充 OAuth 被动重连的回归覆盖：有效 grant、过期后 refresh、永久拒绝 refresh token 三种情况。
- `/mcp-connector status <serverName>` 在状态行下列出该 server 当前注册的 tool 名单。

### 修复

- URL elicitation 取消等待时中止原始 MCP 请求，而不是只隐藏提示。
- URL waiting prompt 会在原始 MCP 调用结束时自动关闭（成功、失败、超时或取消），不依赖 `notifications/elicitation/complete` 到达。
- 启动时等待可选的 `credentials` / `webServer` 服务就绪，不再因初始化顺序永久失败。
- OAuth 重启时复用已保存的 grant，保持 passive；只有 `/mcp-connector auth` 才会强制发起新的浏览器授权。
- 授权服务器返回 `invalid_grant` / `invalid_dpop_proof` 时清掉失效 token 并进入 `authorizing`，不再反复重试已失效的 refresh token。
- OAuth 客户端失效（`invalid_client` / `unauthorized_client`）时清理不可用的客户端信息，便于重新授权。

### 变更

- 客户端上报给 MCP 服务器的版本号更新为 `0.8.0`。
- `/mcp-connector reconnect` 明确为被动重连：复用 access token，过期时静默刷新，不会自己打开浏览器。
- 重新设计插件图标：青色双拱 M 形连接标记与琥珀色端点。
- 插件显示名改为 **MCP Connector** / **MCP 连接器**，并更新插件描述到 v0.8.0 能力。
- 命令入口整合：`status`、`prompt`、`auth`、`reconnect`、`tasks`、`task-list` 统一为 `/mcp-connector <subcommand>`，旧 `/mcp-*` 命令不再注册。
- 发布 tarball 统一输出到 `dist/`：新增 `.npmrc` 的 `pack-destination`，并在 `prepack` 中确保目录存在。

## 0.7.0 — 2026-12-23

### 新增

- 已建立连接断开后的有界指数退避自动重连，以及重连后的 task 跟随、listChanged 订阅恢复。
- `${credential:...}` 凭据模板，适用于 stdio 的 `command` / `args` / `env` / `cwd` 与 HTTP 的 `url` / `headers`；错误和状态文本自动脱敏。
- Streamable HTTP OAuth：metadata discovery、动态客户端注册、Authorization Code + PKCE、DSH webServer 回调、token 持久化与刷新。
- `/mcp-auth` 授权入口，以及 `authorizing` 状态展示。

## 0.6.2 — 2026-12-23

### 修复

- 补齐 MCP Tasks 规范的覆盖与边界处理。

## 0.6.1 — 2026-12-23

### 新增

- 持久化 MCP task 记录，重启或重连后可恢复未终结的 task。
- 订阅 task 通知并用轮询兜底。
- 支持 2025-11-25 legacy Tasks 语义。

## 0.6.0 — 2026-12-23

### 新增

- 支持 MCP `2026-07-28` Tasks 扩展：task 轮询、`input_required`、`tasks/cancel` 等。

## 0.5.0 — 2026-12-23

### 新增

- 支持 `2025-11-25` 与 `2026-07-28` 的 list-changed 订阅：tools / prompts / resources 变更通知。
- tools 列表变化时整组重建并替换 DSH 工具注册。

## 0.4.0 — 2026-12-23

### 新增

- MCP elicitation（form 与 URL 模式）和 MRTR `input_required` 流程。
- URL elicitation 的显式用户确认、系统浏览器打开、一次性 consent 链接，以及等待服务器完成的面板。
- 等待用户回答期间暂停工具调用超时计时。

## 0.3.0 — 2026-12-23

### 新增

- MCP prompts 列出与加载命令 `/mcp-prompt`。

## 0.2.0 — 2026-12-23

### 新增

- MCP resources 支持：list、template list、read，以及 DSH `mcpResources` provider 注册。

## 0.1.0 — 2026-12-23

### 新增

- 初始版本：通过官方 MCP SDK 连接 stdio 和 streamable-http server，注册 tools，提供 `/mcp-status`。
