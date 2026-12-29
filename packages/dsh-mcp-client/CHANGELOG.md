# Changelog

本文件记录 `@insky2005/dsh-mcp-client` 的版本变化。更完整的配置与行为说明见 [README](./README.md) 和 [详细参考](./docs/reference.md)。

> 0.9.0 起，原 `/mcp-*` 命令统一为 `/mcp-connector <subcommand>`；历史版本中的旧命令名保留当时的记录。

## 0.12.0 — 2026-12-29

### 修复

- 适配 DSH `0.4.0-rc.1`：`engines.dsh` 改为 `^0.4.0-rc.1`，`@deepseek-ai/*` peer/dev 依赖同步到 `0.4.0-rc.1`，Cordis / schemastery 同步到 `^4.3.0` / `^3.21.0`。
- 按 DSH 0.4.0 升级指南核对插件使用的 surface，未发现需要迁移的调用（`ctx.on` 选项、关联服务键、Client slot/CSS、LLM 类型声明等均未受影响）；已在 DSH `0.4.0-rc.1` 的隔离 profile 中验证可加载并连接 MCP server。
- 2026-07-28 Tasks：只接受 `tools/call` 的 `CreateTaskResult`；其它方法返回 `resultType: "task"` 按规范判定为无效响应。
- 2026-07-28 OAuth：处理 403 `insufficient_scope` step-up，按 challenge 扩大 scope 并交互授权，连接恢复后自动重试原请求一次。
- 2025-11-25：处理 `URLElicitationRequiredError`（-32042），走 URL elicitation UI，等待 completion 通知后重试原请求一次。
- 按协议世代声明 client capability：2026-07-28 modern 请求只保留 `extensions`，legacy 顶层 `tasks` 仅在 2025 initialize / legacy 连接发送。
- OAuth 新增 `clientRegistration`（`auto` / `cimd` / `dcr`）与 `clientMetadataUrl` 配置，管理页可选注册方式并填写文档 URL。适配层负责传入并托管 HTTPS CIMD 文档；默认 `auto` 未配置 URL 时保持现有 DCR 行为。

### 发布工程

- 根目录 `typecheck` / `test` 现在会先全量 build 两个包；新增 `npm run check:lib`，CI 检查已提交的 `lib` 与 `src` 一致，避免漏提交 adapter 编译产物。
- 新增 GitHub Actions CI 与发布流水线：稳定版使用 `latest`，预发布使用 `beta`，从 `main` 的定时/手动快照使用 `dev`。
- 两个包从 `0.12.0` 起共用一条 release train 版本号，DSH 包精确依赖同版本 core。
- 发布版本先行写入并受校验，避免 GitHub tag、package.json、客户端版本号与依赖版本漂移。

## 0.11.0 — 2026-12-24

### 重构

- 将 MCP 协议实现抽出为独立的 [`@insky2005/mcp-client-core`](../mcp-client-core/CHANGELOG.md)；本包改为 DSH 宿主适配层，依赖 core 的公开入口。
- Core 可脱离 DSH 独立安装与运行：新增 `McpClient` / `createMcpClient()` 多 server runtime、自有生命周期、默认内存实现及单 server `McpSession`，无需 Cordis 服务。
- Core 独立拥有连接、请求期限/取消、重连、发现、elicitation 协议、Tasks、OAuth 流程及与宿主无关的配置和连接状态；DSH 的配置 schema、凭据模板、`ctx.tools` 注册、管理 API、`userQuestions` 和 `webServer` callback 留在本包。
- 现有工具、资源、prompt、命令、管理 API、重连、OAuth 和 Tasks 的行为保持不变；任务持久化域、OAuth credentials key 和 callback 路径保持兼容。

## 0.10.0 — 2026-12-24

### 新增

- 按 server 启用/停用：新增 `config.servers.<name>.enabled`（默认 `true`），设为 `false` 时不连接、不注册该 server 的 tools/resources；`/mcp-connector status` 显示 `disabled`，管理页提供启用/停用开关。
- 按 tool 启用/停用：新增 `config.servers.<name>.disabledTools`（原始 MCP tool 名列表），被停用的 tool 不注册到 `ctx.tools`，server 仍连接并提供其他 tool、resources 与 prompts；管理页的 tool 列表可逐个开关，`tools/list_changed` 后仍按名字过滤。
- Tool 详情：管理页可展开每个 tool 查看 input schema、生效的 `toolCallTimeoutMs` 和 `execution.taskSupport`，并提供「复制 tool 名」；管理 API 的 `runtime.tools` 增加 `rawName`、`inputSchema`、`timeoutMs`、`taskSupport`、`enabled`。管理 API 的 reconnect/authorize 对已停用的 server 返回明确错误。
- OAuth 退出授权 / 清除凭据：新增 `/mcp-connector logout <serverName>` 和管理 API 的 `action: "logout"`，可删除已保存的 OAuth record（access/refresh token、动态客户端注册、discovery 状态），关闭当前会话并回到需要重新授权的 `authorizing` 状态；管理页 OAuth server 增加“退出授权”按钮和内联确认。授权等待中会拒绝清除。
- 配置导入 / 导出：管理页顶部新增导入/导出面板，支持 JSON 和 YAML、粘贴或选择文件、复制和下载；导出采用通用的 `.mcp.json` `mcpServers` 形状（`type: stdio | http`），DSH 专有字段放在 `x-dsh`，导入时完整还原且也接受 VS Code `servers` / 原生 `servers`。支持合并（同名覆盖）或替换全部，未知字段给出 warning，SSE 与配置校验错误会拒绝整次导入。管理 API 增加 `exportConfig` 与 `importConfig` 请求分支。
- 在管理页按需查看 resources 和 resource templates：每个 server 卡片新增“查看 resources”，通过 `action: "listResources"` 调用该连接的 `resources/list` 与 `resources/templates/list`，显示 URI / URI template、名称、描述和 mimeType；支持刷新，空清单和错误状态可见，不修改配置。
- 在管理页按需查看 prompts：每个 server 卡片新增“查看 prompts”，通过 `action: "listPrompts"` 调用该连接的 `prompts/list`，显示名称、标题、描述和 arguments（含是否 required）；支持刷新，空清单和错误状态可见，不修改配置。
- 插件页的 MCP Connector 配置页加入可视化 MCP server 管理：列表、添加、编辑、删除；支持 stdio / Streamable HTTP 字段、OAuth 开关、超时和自动重连设置。
- MCP Connector 配置页为每个 server 显示实时连接状态，并可查看已注册的 tools（公开名和描述）、立即重连、OAuth 授权；页面每 3 秒刷新状态，重连与授权沿用 `/mcp-connector reconnect` / `auth` 的连接逻辑。
- 新增侧边栏 **MCP Connector** 面板入口：注册 `sidebar.panellist` 图标项与 `main` 独立页面，点击即可直接打开 server 管理页；页面与插件页配置入口共用同一份客户端状态与同源管理 API。

### 修复

- 修复深色主题下 MCP Connector 配置页主按钮白底白字、不可读的问题：按钮改用 DSH 的 `button-primary-fill` / `button-primary-hover` 背景和 `label-primary-foreground` 文字 token，随主题自动反色。
- 管理界面改用需登录的同源管理 API（`/dsh-mcp-client/admin/servers`）与 `configEditor.editRow` 读写 `config.servers`，避免 `configForms` 仅发布 volatile 字段时显示 `unavailable`；保存后沿 Loader 正常路径重载连接。
- 管理 API 的 Origin 校验兼容 DSH Desktop：桌面版从 `dsh-app://app` 加载页面，转发给 Host 时已剥离 Origin；现在缺失 Origin（仍要求已登录的 Peer 并拒绝 `Sec-Fetch-Site: cross-site`）和 `dsh-app://app` 都视作同源，修复界面里 Authorize 返回 `Cross-origin requests are not allowed.` 的问题。

### 变更

- 客户端上报给 MCP 服务器的版本号更新为 `0.10.0`。

## 0.9.0 — 2026-12-24

### 新增

- 统一命令入口 `/mcp-connector <subcommand>`，提供 `status`、`prompt`、`auth`、`reconnect`、`tasks`、`task-list` 和 `help`；不带参数也会显示帮助。
- `/mcp-connector status <serverName>` 精确匹配 server，并在状态行下列出该 server 当前注册的 tool 公开名。
- 重新设计插件图标：青色双拱 M 形连接标记与琥珀色端点。
- README 精简为插件说明和快速用法；完整配置与协议说明迁到 `docs/reference.md`；新增独立的完整版本历史。
- 新增 `docs/releasing.md`，约定版本推进、热修复、文档确认和打 tag 的流程。

### 变更

- 旧 `/mcp-*` 命令不再注册，统一使用 `/mcp-connector <subcommand>`。
- 插件显示名改为 **MCP Connector** / **MCP 连接器**，并更新 locale 描述到当前能力。
- `npm pack` 的 tarball 输出改为 `dist/`：`.npmrc` 设置 `pack-destination`，`prepack` 自动创建目录。
- 客户端上报给 MCP 服务器的版本号更新为 `0.9.0`。

## 0.8.0 — 2026-12-24

### Added

- Retry an initial connection failure with the same bounded exponential backoff used for dropped connections; tools are registered after recovery.
- Reconnect immediately when `credentials/reference-updated` matches a referenced `${credential:...}` value, or when a non-connected OAuth record changes via `credentials/record-updated`.
- Add `/mcp-reconnect <serverName>` with a `serverName` input hint. It resets the retry budget and immediately reconnects without starting browser authorization.
- Add OAuth refresh coverage for passive reconnect after expiry, for valid grants, and for permanently rejected refresh tokens.

### Fixed

- URL elicitation cancellation now aborts the original MCP request instead of leaving it pending while only hiding the prompt.
- The URL waiting prompt closes when the original MCP call settles (success, failure, timeout or cancellation), even when no `notifications/elicitation/complete` arrives.
- Wait for optional OAuth services (`credentials` and `webServer`) during startup instead of failing permanently.
- OAuth restart reuses the saved grant passively; only `/mcp-auth` forces a fresh browser authorization.
- Add the missing `serverName` input hint for `/mcp-auth`.
- On `invalid_grant`/`invalid_dpop_proof`, clear the unusable OAuth tokens and report `authorizing` instead of retrying the dead refresh token.
- Treat invalid or unauthorized OAuth clients as unusable registrations and clear them during refresh.

### Changed

- Client version reported to MCP servers is now `0.8.0`.
- `/mcp-reconnect` is documented as passive: reuse the access token, refresh silently when expired, and never open a browser by itself.
