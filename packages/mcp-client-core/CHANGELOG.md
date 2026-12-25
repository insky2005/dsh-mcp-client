# Changelog

## 0.12.0 — 开发中

- 从 `@insky2005/dsh-mcp-client` 提取 host-neutral MCP client core。
- 提供可独立启动的 `McpClient` runtime 和单 server `McpSession`，自带多 server 生命周期、重连、请求期限/取消、discovery、elicitation、Tasks 和 OAuth 协议。
- DSH 相关类型、配置 schema、工具注册、用户交互、凭据存储和管理 API 留在 DSH 适配层；Core 只通过配置解析、elicitation、task store、OAuth 等显式端口协作。
