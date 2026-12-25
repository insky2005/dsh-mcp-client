# Changelog

## 0.12.0 — 开发中

### 修复

- 2026-07-28 Tasks：只接受 `tools/call` 的 `CreateTaskResult`；其它方法返回 `resultType: "task"` 按规范判定为无效响应。
- 2026-07-28 OAuth：处理 403 `insufficient_scope` step-up——把 challenged scope 并入请求 scope 集、发起交互授权并自动重试原请求一次；`stepUpScope` 随 OAuth record 持久化。
- 2025-11-25：处理 `URLElicitationRequiredError`（-32042），复用 URL elicitation UI，等待 `notifications/elicitation/complete` 后重试原请求一次。
- 按协议世代声明 client capability：2026-07-28 modern 请求只发送 `extensions["io.modelcontextprotocol/tasks"]`；legacy 的顶层 `tasks` 只在 2025 initialize / legacy 连接中发送。
- 2026-07-28 OAuth：支持 Client ID Metadata Documents（CIMD）。`McpOAuthConfig` 新增 `clientRegistration: auto | cimd | dcr` 与宿主传入的 `clientMetadataUrl`；`auto` 在授权服务器声明支持且提供 URL 时使用 CIMD、否则回退 DCR；`cimd` 未获支持时明确失败。注册方式/URL 变更会使旧 OAuth record 失效。

- 从 `@insky2005/dsh-mcp-client` 提取 host-neutral MCP client core。
- 提供可独立启动的 `McpClient` runtime 和单 server `McpSession`，自带多 server 生命周期、重连、请求期限/取消、discovery、elicitation、Tasks 和 OAuth 协议。
- DSH 相关类型、配置 schema、工具注册、用户交互、凭据存储和管理 API 留在 DSH 适配层；Core 只通过配置解析、elicitation、task store、OAuth 等显式端口协作。
