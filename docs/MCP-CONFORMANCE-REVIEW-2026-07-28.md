# MCP 规范符合性评审：dsh-mcp-client / mcp-client-core

- 评审日期：2026-12-25（Asia/Shanghai）
- 评审对象：`dsh-mcp-client` 工作区，`main` @ `d88a055`，两个包均为 `0.12.0`
- 基准规范：
  - **2026-07-28（Latest）**：<https://modelcontextprotocol.info/specification/2026-07-28/>
  - **2025-11-25（Previous Stable）**：<https://modelcontextprotocol.info/specification/2025-11-25/>
  - Tasks 扩展：`io.modelcontextprotocol/tasks`，2026-07-28 快照 <https://github.com/modelcontextprotocol/ext-tasks/blob/main/specification/2026-07-28/tasks.md>
- 依赖：`@modelcontextprotocol/client` / `@modelcontextprotocol/server` 2.6.0
- 本次还核对了 2025-11-25 的 legacy Tasks 规范（`basic/utilities/tasks`）和任务扩展 2026-07-28 的 schema。

> **后续处理（2026-12-25）**：按评审意见已修复 F1（2026 Tasks 仅 `tools/call`）、F3（403 `insufficient_scope` step-up）、F4（2025-11-25 `-32042` URL elicitation required）、F5（modern 不再携带 legacy tasks capability）和 F2（CIMD，适配层选择注册方式并传入元数据 URL）。处理记录见文末。

## 结论

**核心互操作能力达标，可以按双协议（dual-era）客户端使用；但不能给出「完全符合 2026-07-28」的无保留结论。**

- 2026-07-28 的必需主线（无 initialize、每请求 `_meta`、`server/discover`、resultType、MRTR、`subscriptions/listen`、stdio / Streamable HTTP 的 2026 形态）均通过：代码、现有测试和本次临时 wire probe 都验证了。
- 2025-11-25 的 initialize 回退、legacy elicitation、legacy listChanged、legacy Tasks、Mcp-Session-Id/SSE 回退也已接入并有测试。
- 发现 **1 个 MUST 级偏差（2026 Tasks 「Supported Methods」）**、**3 个 SHOULD/兼容性缺口**，以及 2 个建议项。详见下方 F1–F6。
- 无阻断性缺陷；在修正 F1 前，规范上应表述为「支持 2026-07-28 的主路径，Tasks 结果类型校验有一处越界」。

## 已执行的验证

```text
npm run typecheck   # 通过
npm test            # 8 个测试文件，137/137 通过（约 30s）
```

另外选了一个临时 vitest wire probe（随后已删除，未留在仓库）：用官方 SDK 的 `createMcpHandler` 起一个 2026-07-28-only 的 Streamable HTTP 端，抓 `McpConnection.connect()` + `callTool()` 的原始 HTTP 请求。抓到 3 个请求：

| 请求 | `MCP-Protocol-Version` | `Mcp-Method` | `Mcp-Name` | body `_meta` |
|---|---|---|---|---|
| `server/discover` | `2026-07-28` | `server/discover` | — | protocolVersion + clientInfo + clientCapabilities |
| `tools/list` | `2026-07-28` | `tools/list` | — | 同上 |
| `tools/call` | `2026-07-28` | `tools/call` | `echo` | 同上；clientCapabilities 含 `extensions.[io.modelcontextprotocol/tasks] = {}` |

同时抓到了 `Accept: application/json, text/event-stream`、`Content-Type: application/json`。这验证了 2026-07-28 的 per-request 元数据、标准请求头、任务扩展 capability 的线上形态（不是只看 SDK 文档）。

## 通过项（要求 → 实现/证据）

### 2026-07-28

| 规范要求 | 结论 | 证据 |
|---|---|---|
| 无常驻 session；每次请求带 `io.modelcontextprotocol/protocolVersion`、`clientCapabilities`（`clientInfo` 为 SHOULD） | ✅ | `session.ts` 显式 `versionNegotiation: { mode: 'auto' }`（约 295 行）；wire probe 见上 |
| `server/discover` + 版本协商；stdio 探测失败回退 initialize | ✅ | `session.ts:293-295`；`integration.test.ts:380` 覆盖 modern-stdio 与 legacy-stdio 双协商；`:428` 覆盖 HTTP |
| `resultType: complete/input_required`；旧服务器缺省当 complete；未知 resultType 视为非法 | ✅ | SDK 2.6.0 的 decoder；`session.ts` 的 task-aware validator 只在 `resultType === 'task'` 时走 task；其余交 SDK |
| MRTR：inputRequests 解答后重试原请求；原样回显 requestState、没有不得添加；新 JSON-RPC id；最多 10 轮 | ✅ | `session.ts:296-300` 的 `inputRequired: {autoFulfill:true,maxRounds:10}`；仓库不解析 requestState（grep 无命中）；`integration.test.ts:890,978,1007` |
| `subscriptions/listen`，listChanged 订阅、subscriptionId 关联、重连后重订阅 | ✅ | SDK 的 `ClientOptions.listChanged`；`integration.test.ts:1474`（modern HTTP）；重连重建 client 后在 `attemptReconnect`/`connectAfterAuthorization` 重新 connect；taskIds 订阅在 `startTaskSubscription`，重连后重开 |
| Streamable HTTP：POST-only、Accept 双类型、JSON 或 SSE 都支持 | ✅ | SDK transport；wire probe |
| 标准请求头 `Mcp-Method` / `Mcp-Name` / `MCP-Protocol-Version`；非 ASCII 的 Base64 sentinel 编码 | ✅ | SDK 2.6.0；wire probe 标头；SDK 的 `mcpParamHeaders.ts` / `encodeMcpParamValue` |
| `x-mcp-header`：校验输入 schema 的约束并排除非法 tool；调用时镜像 `Mcp-Param-*` 头 | ✅ | SDK 2.6.0 的 `scanXMcpHeaderDeclarations`、`buildMcpParamHeaders`；插件把原始 `inputSchema` 原样交给 DSH tool 描述，未过滤 |
| 新的 caching：尊重 ttlMs/cacheScope，方法+参数换缓存键 | ✅ | SDK 2.6.0 的 response cache；`session.ts` 初始 listTools 用 `cacheMode: 'refresh'`；`listChanged` driver 会驱逐缓存 |
| OAuth：PRM 发现、WWW-Authenticate、RFC8414 + OIDC 发现、PKCE S256 + 校验、resource 参数、iss (RFC 9207) 校验、issuer 绑定、application_type、CIMD | ✅（CIMD 见文末处理记录；step-up 见 F3） | SDK 的 `auth()` + `McpOAuth`；`oauth.ts:360-421` 的 provider；`oauth.test.ts`、`integration.test.ts:1794` 等 |
| 移除的功能不再使用：ping、logging/setLevel、notifications/roots/list_changed、HTTP GET 流、Mcp-Session-Id、Last-Event-ID | ✅ | 全仓没有调用；SDK 在 modern era 不发送 |
| 无客户端 JSON-RPC response；stdio 只写合法 MCP 消息 | ✅ | SDK transport/Protocol |
| Elicitation（form/URL），无 mode 视为 form，URL 不自动预取 | ✅ | `elicitation.ts`（mode 分支约 486-495）；URL 必须显式同意后才 open；`integration.test.ts:1079-1179`；`session.ts:320-345` |
| JSON Schema 2020-12：输入/输出 schema 允许 2020-12 关键字 | ✅/注意 | 插件对 inputSchema 不做裁剪（原样传给 DSH tool）；但 DSH `createMcpToolDefinition` 对 `outputSchema` 只接受 DSH 子集，子集外会丢弃（`supportedOutputSchema`）——这是 host 的 SHOULD 级限制，未作为缺陷计分 |
| Tasks 扩展（`io.modelcontextprotocol/tasks`） | ⚠️ F1 | capability 已随每请求发送；tasks/get/update/cancel、inputRequests、ttlMs/pollIntervalMs、持久化 taskId、notifications/tasks 均实现 |
| 其它 2026 扩展（MCP Apps、Skills over MCP 等） | 不适用 | 可选扩展；未声明即不要求 |

### 2025-11-25 兼容

| 要求 | 结论 | 证据 |
|---|---|---|
| initialize / notifications/initialized 生命周期、版本协商 | ✅ | SDK 2.6.0 legacy 分支；`integration.test.ts:380/428` 显示与 2025 server 协商为 2025-11-25 |
| 2025 Streamable HTTP（Mcp-Session-Id、GET 流、可恢复 SSE、Last-Event-ID 等） | ✅ | SDK legacy transport |
| tools / resources / prompts / properties | ✅ | 现有 137 项测试 + `integration.test.ts` 的 resources/prompts 测试 |
| 2025 elicitation：请求式 elicitation/create、URL mode、elicitationId、completion notification | ✅（-32042 例外，见 F4） | `session.ts:318-355`；`integration.test.ts:954,1197-1334` |
| 2025 listChanged（notifications/*/list_changed） | ✅ | SDK listChanged legacy 分支；`:1448`（stdio）与 `:1474` 附近（HTTP） |
| 2025 Tasks：tasks/list、tasks/get、tasks/result、tasks/cancel、execution.taskSupport、related-task metadata | ✅ | `legacy-tasks.ts` + `session.ts:1051-1166`（callLegacyTask/followLegacyTask/listLegacyTasks）；`integration.test.ts:2263-2371`；低层 `legacy-task-server.ts` |
| 2025 OAuth 发现、PKCE、resource、refresh 等 | ✅ | 同上的 2026 表；2025 还要求 OIDC discovery 优先顺序，由 SDK 实现 |
| roots / sampling / logging | 未声明 | 规范中都是可选能力；2026 标记为 deprecated；不声明 capability 即没有义务 |

## 发现（按严重度）

### F1（P1，MUST）2026 Tasks：对 `tools/call` 以外的方法也接受 `CreateTaskResult`

**规范**：2026-07-28 Tasks 扩展 *Supported Methods* 只列 `tools/call`；同文还规定：

> A client that receives `CreateTaskResult` in response to an unsupported request type **MUST** interpret this as an invalid response to the request.
> The following methods currently support task-augmented execution: `tools/call`.

（<https://github.com/modelcontextprotocol/ext-tasks/blob/main/specification/2026-07-28/tasks.md#supported-methods>）

**实现**：`packages/mcp-client-core/src/session.ts:63-75` 的 `TASK_CAPABLE_REQUEST_SCHEMAS` 把以下方法都算成 task-capable：`tools/list`、`prompts/list`、`prompts/get`、`resources/list`、`resources/templates/list`、`resources/read`、`completion/complete`；`installTaskAwareRequestDispatch()`（约 975-1017）会为这些方法注册 `acceptResultType(method, 'task')` 并把 task handle 继续轮询。`docs/reference.md:418` 也写成「都可以返回 resultType: "task"」，测试 `packages/dsh-mcp-client/test/integration.test.ts:2204` 还把 `resources/read` 返回 task 当作正例。

**影响**：这是规范 MUST 的反面：这些方法上的 `CreateTaskResult` 应被判为 invalid response（SDK 默认就会抛 `UnsupportedResultType`），现在却会被接受并完成轮询。对合规服务器无直接互操作危害，但会让不合规/恶意的服务器把非约定方法导入 task 生命周期，也使「全量 conformance」的结论不成立。

**建议修复**：删除 `TASK_CAPABLE_REQUEST_SCHEMAS` 中除 `tools/call` 之外的条目和对应的 `acceptResultType` 调用；其它方法交回 SDK 的标准 schema 校验（自然抛 UnsupportedResultType）。删除 `integration.test.ts:2204` 这条越界测试。规范只说「future revisions 应可容纳更多方法」，不等于现在要接受。

### F2（P2，SHOULD）2026 OAuth：未实现 Client ID Metadata Documents

**规范**：2026-07-28 `basic/authorization/client-registration` 写明 clients 和 authorization servers **SHOULD** support OAuth Client ID Metadata Documents，且 DCR 已 deprecated（仍可为旧服务器回退）。Client Registration 还给出优先级：pre-registered → CIMD（若 AS 声明 `client_id_metadata_document_supported`）→ DCR。

**实现**：`packages/mcp-client-core/src/oauth.ts:360-371` 的 `clientMetadata` 只有 client_name/redirect_uris/grant_types/response_types/token_endpoint_auth_method/scope；provider 不支持把 `client_id` 指向 HTTPS URL 的元数据文档，也不会检查 AS metadata 的 `client_id_metadata_document_supported`。`docs/reference.md:181` 描述的流程只有动态客户端注册。

**影响**：不是 MUST；只支持 DCR/预注册的服务器仍能工作。但在 2026 规范下这属于推荐路径缺失（DCR 已 deprecated）。

**建议**：加 CIMD 支持（在 DSH webServer 上托管 `/mcp/oauth/client-metadata/<id>.json`、`client_id` 用该 HTTPS URL、redirect_uris 一致），并在选择 client 时检查 AS 的 `client_id_metadata_document_supported`；保持预注册和 DCR 回退。

### F3（P2，SHOULD）OAuth：403 insufficient_scope 的 step-up 授权未接

**规范**：2026-07-28 `basic/authorization`：`Clients MUST treat the scopes provided in the challenge as authoritative for the current operation`；`Clients SHOULD respond ... via a step-up authorization flow`（对用户代表型 client 是 SHOULD）。challenge 里的 `scope` 在 `WWW-Authenticate: Bearer error="insufficient_scope"` 的 `scope` 参数里。

**实现**：`oauth.ts:353-358` 的 `transportAuth` 只返回 `{token, onUnauthorized}` 这个最小 `AuthProvider`。SDK 2.6.0 的 StreamableHTTP 在 403 `insufficient_scope` 时，只有拿到 `OAuthClientProvider` 才能自动 step-up；最小 AuthProvider 下会抛 `InsufficientScopeError`，错误直接落到 runRequest 的 `failed: ...`，没有按 challenge scope 重新授权并重试。全仓 grep `insufficient_scope|InsufficientScope` 为 0。

**影响**：仅影响需要增量/扩大 scope 的 OAuth server；不影响初次授权和普通 401 刷新。

**建议**：捕获 `InsufficientScopeError`（它有 `requiredScope` 和 resource_metadata），合并已授权 scope 后调用 `authorize()`/`auth()` 重走授权，成功后重试原请求；设置重试上限。SDK 已经暴露了 `computeScopeUnion` 等工具和 `onInsufficientScope` 选项，可以直接接。

### F4（P2，2025 兼容缺口）未处理 2025-11-25 `URLElicitationRequiredError`（-32042）

**规范**：2025-11-25 `client/elicitation` 定义：当请求需要 URL mode elicitation 完成才能继续时，server MAY 返回 `URLElicitationRequiredError`（code `-32042`），`data.elicitations` 里给 URL mode 项（带 `elicitationId`）；客户端「可以等待 `notifications/elicitation/complete` 后重试原请求」。

**实现**：全仓（不含 node_modules）grep `32042|URLElicitation` 为 0；`session.ts:348-355` 的 completion notification handler 只在已经进行中的 URL elicitation 有 waiter 时才生效，没有对 -32042 的捕获/呈现/重试路径。错误会在 `session.ts:843-871` 被包成普通的 `failed: ...` 工具错误返回给模型。

**影响**：2025-11-25 的 URL elicitation 支持只覆盖了由 server 主动发 `elicitation/create (mode:url)` 的路径，覆盖不了「先报错、用户完成后再重试」的协议流程。不是 MUST 条款，但属于 2025-11-25 的正式协议能力缺口。

**建议**：在 core 的 tool-call / resource / prompt 请求的 catch 处识别 JSON-RPC error.code === -32042，取出 data.elicitations（校验 mode/elicitationId/url），复用现有 URL 提问 UI 和 consent；通过 `waitForElicitationComplete` 后在限额内重发原请求。

### F5（P3，卫生）modern 请求的 clientCapabilities 里还带着 legacy 的 `tasks: { list: {}, cancel: {} }`

**证据**：wire probe 的三个 2026 请求里 `io.modelcontextprotocol/clientCapabilities` 都是：`{"tasks":{"list":{},"cancel":{}},"extensions":{"io.modelcontextprotocol/tasks":{}}}`。该 `tasks` 顶层字段是 2025-11-25 legacy Tasks 的写法；2026 `ClientCapabilities` schema 没有它。

**判断**：2026 规范说 capabilities 「not a closed set」，所以不构成硬性违规；但把 legacy 方言混在 modern 请求里不理想，且可能让宽松服务端误判。建议按 `getProtocolEra()` 只在 legacy 时带 `tasks`，modern 只带 `extensions`（`TasksClientExtension` 已经放入 extensions）。

### F6（待确认，MUST 的表述边界）2026 断开的 response stream 没有自动「重新发起为新请求」

**规范**：2026 changelog 写「A broken response stream loses the in-flight request; clients MUST re-issue it as a new request with a new request ID (SEP-2575).」

**实现**：`session.ts:843-871` 有连接级错误处理后，只**抛错**给调用者；`recoverAfterDisconnect()`（756-782）只在 task follow 循环里被使用，普通 tools/call / resources/read / prompts/get 不会自动重试。SDK 的 request 层也没有看到通用的 broken-stream 重发（只有 HeaderMismatch 的重查 tools/list 后重试）。若重试，新的请求当然会有新的 id。「MUST re-issue」若要求客户端自动重发，则此项也应记为偏差；若只要求重试时不得复用旧 id，则当前实现（抛错让调用者重发）可算满足。建议与规范作者确认后，为幂等请求补一次新 id 重发。

## 不算缺口的东西（已确认可选 / 已明确不做）

- `resources/subscribe` / 按 URI 的 `notifications/resources/updated`：2026 已由订阅流取代，且订阅能力本来就是客户端可选（`resources.subscribe`）；plugin 文档已声明不支持。
- roots / sampling：可选，2026 已 deprecated；不声明 capability 就没有义务。
- logging：可选，2026 已 deprecated；未用 `logLevel` `_meta`。
- `completion/complete`：server utility 可选，客户端可以不用；它出现在 F1 的 task map 只是越界的一部分。
- `toolLoading: on-demand`：不是 MCP 规范的一部分，是 DSH 自定义配置；不作 conformance 项。
- icons：插件没有渲染图标；规范对「支持渲染图标」的客户端才有 MUST。
- MCP Apps / Skills over MCP 等扩展：可选，未声明。

## 建议的优先修正顺序

1. **F1** — 把 2026 Tasks 的 task 结果限定到 `tools/call`（必须，唯一 MUST 级）。
2. **F3** — 接入 403 insufficient_scope step-up（2026 SHOULD，影响常见 OAuth）。
3. **F4** — 补 2025 -32042 URL elicitation required 流程。
4. **F2** — CIMD 支持（2026 SHOULD，DCR 已被标 deprecated）。
5. F5/F6 卫生与边界确认。

## 关键引用

- `packages/mcp-client-core/src/session.ts:53-75, 279-356, 947-1017, 1051-1166`
- `packages/mcp-client-core/src/session.ts:290-300`（capabilities、versionNegotiation、inputRequired）
- `packages/mcp-client-core/src/oauth.ts:353-421`
- `packages/dsh-mcp-client/test/integration.test.ts:380, 428, 890, 978, 1474, 2204, 2263, 2330, 2350`
- `packages/dsh-mcp-client/docs/reference.md:286, 418, 504`
- 规范：`2026-07-28/basic/transports/streamable-http`（headers、x-mcp-header、backward compatibility）、`.../basic/patterns/mrtr`、`.../basic/patterns/subscriptions`、`.../basic/authorization`、`.../basic/authorization/client-registration`；`2025-11-25/client/elicitation`、`2025-11-25/basic/utilities/tasks`

## 后续处理记录（2026-12-25）

已修复并验证：

- **F1**：删除 `TASK_CAPABLE_REQUEST_SCHEMAS` 及非 `tools/call` 方法的 task-aware request 覆盖；其它方法收到 `resultType: "task"` 时由 SDK 标准 decode 抛 `UnsupportedResultType`。原 `resources/read` task 正例测试改为断言拒绝。
- **F3**：`runRequest` 捕获 `InsufficientScopeError` → `McpOAuth.addChallengeScope()` 合并 challenge/配置/已授予 scope 到 `stepUpScope`（随 OAuth record 持久化）→ `authorize()` 走一次交互授权 → 连接恢复后自动重试原请求一次；`onerror` 不再把 403 challenge 当成断线。新增 OAuth step-up 集成测试（`authUrl` 的 scope 含 `mcp:read mcp:write`）。
- **F4**：`runRequest` 捕获旧协议 `UrlElicitationRequiredError` → 逐条走既有 URL 同意 UI → 等 `notifications/elicitation/complete`（受 `elicitationTimeoutMs` 约束）→ 自动重试原请求一次；新增 legacy stdio 集成测试。
- **F5**：`_capabilities.tasks` 改为按协商 phase/era 的 enumerable accessor：modern（含 `server/discover` 探测）不序列化 legacy 顶层 `tasks`，只发送 `extensions['io.modelcontextprotocol/tasks']`；legacy initialize/legacy 连接仍发送 `tasks: { list, cancel }`。新增 HTTP wire 捕获回归测试 `test/wire-capabilities.test.ts`。
- **F2**：core 支持 CIMD（`clientRegistration: auto | cimd | dcr` + 宿主传入的 `clientMetadataUrl`，`auto` 在 AS 声明 `client_id_metadata_document_supported` 时走 CIMD、否则 DCR；`cimd` 严格失败）；DSH 配置层/管理页新增这两个字段，默认 `auto` 且未配 URL 时保持现有 DCR。CIMD 的元数据文档由适配层/部署方提供与托管。
- **文档**：`docs/reference.md` 的 Tasks 能力列表已按 2026-07-28 Supported Methods 收紧；补充 step-up 与 -32042 说明；两个 CHANGELOG 的 0.12.0 开发中条目已记录。

验证：`npm run typecheck`、`npm test`（146 passed，9 个测试文件）、`npm run accept:core` 均通过。

## 本地安装冒烟（2026-12-25）

- 用 DSH CLI 在隔离 `DSH_HOME`（`.dsh-local-test`）中从 shipped `web` 模板新建 `review` profile，执行 `dsh plugin --profile review add link:<workspace>/dsh-mcp-client/packages/dsh-mcp-client` 安装成功（bundled pnpm）。
- `dsh --profile review --dump-config` 确认 `insky2005-dsh-mcp-client` 已进入组合配置；用全新进程启动 `--host 127.0.0.1 --port 58811`，token 登录后 `GET /dsh-mcp-client/admin/servers` 返回 200。
- 通过该插件管理 API 添加 stdio fake server（modern）后，runtime 报 `connected`、11 个工具，实际调用验证链路；当前 desktop profile 的 `link:` 安装也继续可用（`mcp__demo__echo` → `echo:post-install-smoke`）。
- 备注：`plugin_manager` 的 install_bundle 权限升级被拒，因此没有重装正在运行的 desktop profile；本地安装验证在隔离 profile 完成。
