# @insky2005/dsh-mcp-client — 详细参考

完整的行为说明、配置项、协议适配和开发注意事项。快速上手见 [README](../README.md)，版本变化见 [CHANGELOG](../CHANGELOG.md)。

## 配置

插件的 `cordis.patch.yml` 只插入一个配置为空的插件行：

```yaml
- insert:
    - id: insky2005-dsh-mcp-client
      name: '@insky2005/dsh-mcp-client'
      config:
        servers: {}
```

在 profile 的用户 patch 中（通常通过 `configEditor`，不要手改运行中的 profile 文件）给这一行写 `config.servers`：

```yaml
- id: insky2005-dsh-mcp-client
  name: '@insky2005/dsh-mcp-client'
  config:
    servers:
      demo:
        transport: stdio
        enabled: true
        disabledTools: ['slow']
        command: node
        args: ['/absolute/path/test/fake-server.ts', legacy]
      remote:
        transport: streamable-http
        url: 'http://127.0.0.1:3333/mcp'
        headers: {}
        # OAuth 可选；令牌通过 DSH credentials 记录保存
        # oauth:
        #   scope: 'mcp:read'
        # reconnect:
        #   enabled: true
        #   initialDelayMs: 500
        #   maxDelayMs: 30000
        #   maxAttempts: 10
```

`serverName` 是 `servers` 的键，必须匹配 `^[A-Za-z0-9_-]{1,32}$`；同一份配置里不能出现仅大小写、`-`、`_` 不同的两个名字。

| 字段 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `transport` | 是 | — | `stdio` 或 `streamable-http` |
| `enabled` | 否 | `true` | 设为 `false` 时不连接也不注册该 server；配置保持不变，可随时重新启用 |
| `disabledTools` | 否 | `[]` | 不注册的原始 MCP tool 名列表；server 仍会连接并保留其他 tool、resources 与 prompts |
| `command` | stdio 必填 | — | 启动的可执行文件 |
| `args` / `env` / `cwd` | 否 | `[]` / `{}` / — | stdio 子进程参数、额外环境变量、工作目录 |
| `url` | streamable-http 必填 | — | MCP HTTP 端点，必须是 http(s) 绝对地址 |
| `headers` | 否 | `{}` | 附加到 HTTP 请求的请求头 |
| `toolCallTimeoutMs` | 否 | `60000` | 单次 MCP 请求等待超时（毫秒）；用户回答 elicitation 的时间不计入 |
| `elicitationTimeoutMs` | 否 | `300000` | 一次 elicitation 问题批次的**最小**等待预算（毫秒） |
| `elicitationQuestionTimeoutMs` | 否 | `60000` | 每个 elicitation 问题的预算；总预算 = `max(elicitationTimeoutMs, 问题数 × 该值)` |
| `reconnect` | 否 | 见下 | 自动重连策略：`enabled`、`initialDelayMs`、`maxDelayMs`、`maxAttempts` |
| `oauth` | 否 | — | 仅 streamable-http；启用 OAuth，可设 `clientId`、`scope`、`clientRegistration`（`auto` / `cimd` / `dcr`）、`clientMetadataUrl`、`requestTimeoutMs`、`authorizationTimeoutMs` |

未知字段会报配置校验错误。stdio 子进程的环境不是整个 `process.env`，而是 `@deepseek-ai/dsh-subprocess` 的 `scrubbedParentEnv()` 再合并用户配置的 `env`。

仍**不支持**：`toolLoading: on-demand`、按 URI 的 `resources/subscribe` 更新通知。2026 Tasks 扩展和 2025-11-25 legacy Tasks 均已支持。

### 按 server / tool 启用与停用（v0.10.0）

- `enabled: false` 会暂停整个 server：不建立 stdio/HTTP 连接、不注册 tools 或 resource provider，`/mcp-connector status` 显示 `demo: disabled`。配置行本身保持不变；在管理页勾选启用并保存后，插件按新配置重新加载并连接它。缺省值为 `true`。
- `disabledTools` 按**原始 MCP tool 名**（不是公开名 `mcp__<server>__<tool>`）停用个别 tool。被停用的 tool 不会注册到模型可用的 `ctx.tools`；其余 tool、resources、prompts 和 server 连接不受影响。`tools/list_changed` 后会按当前名字重新过滤，仍存在且被停用的名字保持停用。列表里的未知名字会被忽略。
- 管理页会为每个 server 显示启用/停用复选框；展开 tools 后，每个 tool 也有独立开关。两个开关都通过正常配置写入保存，因此都会按 Loader 的常规路径重载这个插件的连接。
- 每个 tool 可以展开查看 **input schema**、生效的 `toolCallTimeoutMs`（`timeoutMs`）和 MCP `execution.taskSupport`（`required` / `optional` / `forbidden`，未声明则显示未声明）；还有「复制 tool 名」按钮，复制的是公开名 `mcp__<server>__<tool>`。
- 管理 API 的 `runtime.tools` 仍包含该 server 的所有已发现 tool（包括被停用的），每项现在是 `{ name, rawName, description, inputSchema, timeoutMs, taskSupport, enabled }`。`status.tools`（`connected` 后的计数）只计已启用的 tool。

## 可视化服务器管理（v0.10.0）

侧边栏提供一个 **MCP Connector** 面板入口（`sidebar.panellist`），点击后直接在主内容区打开完整的 server 管理页，无需先进入插件页。它和 **插件** 页里的 **MCP Connector** 配置页使用同一个管理界面（`plugins.row.config`），两边改动会同步；独立页面有顶部标题和说明，内嵌配置页则使用插件页自己的标题。它可以：

- 列出已配置的 servers，并显示 transport、目标和 OAuth 标记
- 添加 / 编辑 / 删除 server（保存前确认删除）
- 配置 `serverName`、stdio 的 `command` / `args` / `cwd` / `env`，或 HTTP 的 `url` / `headers`
- 配置 HTTP OAuth、三类超时和 `reconnect` 四项设置
- 用 `${credential:NAME}` 引用 DSH credentials，不在状态或错误文本中暴露解析后的值
- 显示每个 server 的实时连接状态（disabled / connecting / connected / reconnecting / authorizing / failed / conflict）、工具数、下一次重试时间和错误，并定时刷新
- 展开“查看 tools”，查看该 server 的公开 tool 名（`mcp__<server>__<tool>`），并可单独启用/停用每个 tool；展开 tool 详情查看 input schema、调用超时和 task 支持，也可复制 tool 名
- 展开“查看 resources”，按需列出该 server 的 resources 和 resource templates（URI / uriTemplate、名称、描述、mimeType）；这是只读清单，不读取 resource 内容
- 展开“查看 prompts”，按需列出该 server 的 prompts 模板（name、title、description 及 arguments），加载仍通过 `/mcp-connector prompt <server> <prompt> [JSON]`
- 用每个 server 卡片的启用/停用开关暂停或恢复连接（写入 `config.servers.<name>.enabled`），无需删除配置
- 对 server 执行“重连”（被动重连，语义同 `/mcp-connector reconnect`）和 OAuth 服务器的“授权”（显式授权，语义同 `/mcp-connector auth`）；授权等待期间显示“打开授权页”链接；OAuth server 的“退出授权”按钮经确认后清除已保存的 OAuth 凭据并回到 `authorizing`

界面写入的就是 profile patch 里的 `config.servers`。浏览器通过需要登录的同源管理 API `/dsh-mcp-client/admin/servers` 读取和提交；`GET` 同时返回当前 plugin generation 的实时 `runtime`（各 server 的 `status` 和已发现 `tools`，每个 tool 带启用状态及详情）。保存调用 `configEditor.editRow`，经 Loader 的正常配置重载路径校验并重建连接。请求还会校验自定义请求头、当前配置 revision 和请求来源，避免跨站写入与过期覆盖；Host 拒绝修改时界面会提示保存失败。来源校验与 DSH 自身规则一致：带 `Origin` 时必须是当前 Host 或 Desktop 的 `dsh-app://app`，缺失 `Origin` 视为同源（路由仍要求已登录的 Peer），并拒绝 `Sec-Fetch-Site: cross-site`。DSH Desktop 页面从 `dsh-app://app` 加载，其已认证的转发器会剥离 `Origin` 后再交给 Host；此前插件只接受严格相等的 Origin，桌面版点 Authorize 会得到 `Cross-origin requests are not allowed.`，现在已兼容。`runtime` 由 `src/index.ts` 从当前连接和工具注册派生，tool 清单随 `tools/list_changed` 更新。重连、授权和退出授权是同一个 JSON 路由上的 `{ revision, action: "reconnect" | "authorize" | "logout", serverName }` 请求：重连直接调用该 server 的 `connection.reconnectNow()`（被动授权，不打开浏览器）；授权对启用了 `oauth` 的 streamable-http server 调用 `connection.authorize()`（显式授权，会打开浏览器）；退出授权调用 `connection.clearOAuthCredentials()` 并返回 `outcome: "cleared"`，清除凭据且不打开浏览器。未配置 OAuth 的 server 会返回明确错误。已停用的 server 不接受这些 action（返回 400 与明确错误）；同一 server 上并发的 action 返回 409；action 不改写配置，也不会触发插件重载。命令行 `/mcp-connector status`、`reconnect`、`auth` 和 `logout` 仍然可用，并与这些界面操作使用同一套连接状态。

## 配置导入 / 导出（v0.10.0）

管理页顶部的 **导入配置** / **导出配置** 可以在 JSON 和 YAML 之间迁移备份；相关接口沿用 `/dsh-mcp-client/admin/servers` 的登录、同源、请求头和 revision 校验，不增加新路由。MCP 协议本身没有正式规定统一的配置文件格式；这里采用常见客户端通用的 `.mcp.json` 的 `mcpServers` 形状，并提供 `x-dsh` 扩展区保存 DSH 专有字段。

```json
{
  "mcpServers": {
    "local": {
      "type": "stdio",
      "command": "node",
      "args": ["server.js"],
      "env": {},
      "x-dsh": {
        "enabled": true,
        "disabledTools": ["slow"],
        "toolCallTimeoutMs": 60000,
        "reconnect": { "enabled": true, "initialDelayMs": 500, "maxDelayMs": 30000, "maxAttempts": 10 }
      }
    },
    "remote": { "type": "http", "url": "https://mcp.example.com/mcp", "headers": {} }
  }
}
```

- `type: "stdio"` 条目使用 `command` / `args` / `env` / `cwd`；`type: "http"` 条目使用 `url` / `headers`。导出时 streamable-http 写成常见的 `type: "http"`；导入也接受 `streamable-http`、`streamableHttp`、`streamable_http` 别名，以及省略 `type` 时按 `url` → HTTP、`command` → stdio 推断。SSE 不受支持，会拒绝该次导入并说明原因。
- DSH 专有字段 `enabled`、`disabledTools`、`reconnect`、`toolCallTimeoutMs`、`elicitationTimeoutMs`、`elicitationQuestionTimeoutMs` 和 `oauth` 导出在每项的 `x-dsh` 对象中；其他客户端可以忽略，导回本插件时可完整还原。导入也接受这些字段直接写在项上。
- 导入根的两种形状都接受：常见 `.mcp.json` 的 `mcpServers`，或 VS Code 使用的 `servers`（也兼容本插件原生 `servers` 条目）。同一文档不能同时出现两者。标准形状中没有声明的字段会被忽略并在结果中列为 warning；使用了它不认识的 `type`、缺命令/URL 或配置校验失败时整次导入失败，不会写入半份配置。标准条目中的 `disabled: true` 会对应 `enabled: false`。
- 导入方式：`merge` 合并同名覆盖、保留其他 server；`replace` 替换全部 `servers`。管理页的导入面板默认合并；API 省略 `mode` 时默认 `replace`。成功导入会把结果交给 `configEditor.editRow`，沿 Loader 正常路径重载连接与状态。
- 导出包含配置中的字面值；`${credential:NAME}` 模板保持原样、不会被解析成凭据值，但如果你在 `env` / `headers` 里直接写了 secret，它会原样出现在导出文件里，备份和分享时请留意。
- API：`POST { revision, exportConfig: { format: "json" | "yaml" } }` 返回 `{ ok, format, filename, text }`（文件名 `mcp.json` / `mcp.yaml`）；`POST { revision, importConfig: { text, format?: "auto" | "json" | "yaml", mode?: "replace" | "merge" } }` 返回 `{ ok, mode, format, imported, warnings }`。`format` 省略时为自动识别，JSON / YAML 解析都失败或配置校验失败返回 400，revision 过期返回 409。界面支持粘贴文本或选择 `.json` / `.yaml` / `.yml` 文件，并可复制导出文本或下载文件。

## 自动重连（v0.7 起）

每个已成功建立过的连接断开后，插件按 `reconnect` 策略进行有界指数退避重连：

```yaml
reconnect:
  enabled: true          # 默认 true
  initialDelayMs: 500    # 第 1 次重试等待，默认 500ms
  maxDelayMs: 30000      # 退避上限，也是默认值；达到上限后保持 maxDelayMs
  maxAttempts: 10        # 一轮断线最多尝试次数，默认 10
```

第 N 次尝试前等待 `min(maxDelayMs, initialDelayMs × 2^(N-1))` 毫秒。`maxAttempts` 次都失败后连接进入 `failed`，之后不会继续重试；重新加载插件会开始新一轮。**初次连接失败也进入同一套退避重试**：连接对象保留，`/mcp-connector status` 显示 `reconnecting`（带 attempt、上限、下一次时间和最近错误）；恢复成功后会把工具补注册进来。重连期间 `/mcp-connector status` 就是这套状态。

- 重连使用全新的 SDK client / transport；成功后重新执行协商和 `tools/list`，整组替换该 server 的 DSH tools（新工具出现、旧工具消失都会反映），`/mcp-connector status` 的工具数也刷新。resource provider 保持同一个注册对象，内部改用新连接；`/mcp-connector prompt` 每次调用实时读取新连接，因此 resources / prompts 状态也随之恢复。2026 `listChanged` 订阅由新建的 client 重新打开。
- **进行中的 task 不会因断线失败或取消**：task 跟随循环识别连接级错误后进入重连等待（期间暂停该调用的 `toolCallTimeoutMs` 计时），成功后对同一个 taskId 继续 `tasks/get`；legacy task 则继续 `tasks/result`。2026 的 taskIds `subscriptions/listen` 在重连后会尽量重新打开；通知仍只是唤醒信号，轮询照常兜底。
- taskId 已持久化但未终结的 task 在每次重连成功后都会再次 resume；已在进行中的同 taskId follower 不会重复启动。重启恢复与断线恢复使用同一套 task 记录和去重逻辑。
- 重连成功后 task 的最终结果仍由原工具调用返回（如果原调用还在等待）；进程重启后的最终结果仍可用 `/mcp-connector tasks` 查看。

## 凭据热更新与手动重连

- 监听 `credentials/reference-updated`：命中某个 server 配置里 `${credential:...}` 引用的凭据时，立即重建该 server 的连接（清掉退避计时器、重置尝试预算，重新解析模板），无需重载插件。
- 监听 `credentials/record-updated`：OAuth grant 记录更新时，非连接态会立即重连；连接中时 token provider 会在每次请求读取最新 record，不会打断正在进行的调用。
- `/mcp-connector reconnect <serverName>`：立即重试一次，并重置后续自动退避预算，适用于初次失败、已耗尽 `maxAttempts`、或想手动刷新连接的情况。它只走被动授权：复用 access token，过期时用 refresh token 刷新，**不会打开浏览器**。成功后会重新 `tools/list` 并替换工具注册；如果 refresh token 被授权服务器拒绝，会清掉失效 grant 并显示 `authorizing`，此时再用 `/mcp-connector auth`。`/mcp-connector auth` 则始终是显式重新授权流程，即使当前 grant 仍有效也会清掉并打开浏览器。

## 凭据模板（v0.7 起）

stdio 的 `command` / `args` / `env` 值 / `cwd`，以及 streamable-http 的 `url` / `headers` 值都支持 `${credential:NAME}`：

```yaml
servers:
  api:
    transport: streamable-http
    url: '${credential:API_BASE_URL}/mcp'
    headers:
      Authorization: 'Bearer ${credential:API_TOKEN}'
```

`NAME` 是 DSH credential reference（POSIX 环境变量样式，如 `API_TOKEN`），值每次建立/重连连接时通过 `ctx.credentials.resolve()` 重新解析，不写回配置。引用了不存在的凭据时，该 server 的状态显示 `credential "NAME" is not configured`，不会使用或打印任何 secret。已解析和 OAuth 得到的 secret 会从连接错误、status 与 warning 文本中替换为 `[redacted]`。格式错误的 `${...}`（不是恰好一个 `${credential:NAME}`）会在配置校验时拒绝。未使用模板时不需要 `ctx.credentials`。

## OAuth（v0.7 起，仅 streamable-http）

给 HTTP server 增加 `oauth: {}` 即启用：

```yaml
- id: insky2005-dsh-mcp-client
  name: '@insky2005/dsh-mcp-client'
  config:
    servers:
      secure:
        transport: streamable-http
        url: 'https://mcp.example.test/mcp'
        oauth:
          scope: 'mcp:read'          # 可选；缺省用 server 的 challenge/元数据
          clientId: 'pre-registered' # 可选；预注册 client_id，优先于下面的注册方式
          # clientRegistration: 'auto'  # auto（默认）/ cimd / dcr
          # clientMetadataUrl: 'https://your-host.example/oauth/client-metadata.json'  # 部署方托管的 CIMD 文档 URL
          requestTimeoutMs: 10000
          authorizationTimeoutMs: 600000
```

实现使用官方 SDK 2.6 的 MCP OAuth 流程：Protected Resource / Authorization Server metadata discovery、按 `clientRegistration` 选择 Client ID Metadata Documents 或动态客户端注册、Authorization Code + PKCE、token exchange。客户端 metadata 使用 `client_name: DeepSeek Harness`，并采用与内置客户端相同的 `/mcp/oauth/callback/<64位hex>` 回调路径形状，以匹配 authx 等部署的 DCR 信任类白名单。回调由 DSH 的 `webServer` 提供，每个 server 使用 `/mcp/oauth/callback/<64位sha256>`（与内置 MCP 客户端相同的 DCR 信任回调形状；在 DSH 中挂到 `webserver/request` 预路由事件上，避免跨站重定向被普通路由的 source check 拒绝；只接受本实例生成的随机 `state`，一次性使用并校验 `iss`）。启动和自动重连是 passive 的：只复用 access token 或 refresh token，不会自动打开浏览器。如果已有凭据无法刷新，该 server 进入 `authorizing` 并提示运行 `/mcp-connector auth <serverName>`；执行该命令后才打开默认浏览器，`/mcp-connector status` 同时显示 `authorizing — open <url>`。回调端口在 DSH 重启后会变化，但 token/refresh token 不绑定这个临时端口，不会因此触发重新登录。`authorizationTimeoutMs` 覆盖浏览器回调与 token exchange，超时后显示 `failed: ... OAuth authorization timed out`。

**Client ID Metadata Documents / 客户端注册方式（2026-07-28）**：`oauth.clientRegistration` 可选 `auto`（默认）、`cimd`、`dcr`；`oauth.clientMetadataUrl` 是部署方提供的 HTTPS 元数据文档 URL（必须含非根路径）。`auto` 在授权服务器声明 `client_id_metadata_document_supported: true` 且配置了 URL 时使用 CIMD（`client_id` 就是该 URL，不再发 DCR 注册请求），否则回退 DCR；`cimd` 只在 AS 声明支持时成功，未声明会明确失败；`dcr` 只走动态客户端注册。预注册 `clientId` 存在时优先。**元数据文档由适配层/部署方提供和托管**：文档的 `client_id` 必须等于该 URL，`redirect_uris` 必须包含当前 server 的 `/mcp/oauth/callback/<sha256>` 回调地址，`client_name` 等与使用的 client metadata 一致；core 只把该 URL 作为 `clientMetadataUrl` 交给 SDK 的 CIMD 流程并校验格式。DSH 不会用本地 HTTP origin 冒充 HTTPS 文档，需由部署方在可达的 HTTPS URL 上托管。注册方式、CIMD URL 和 DCR 的 clientInformation/discovery 都保存在同一个 OAuth record；切换 `clientRegistration` 或 `clientMetadataUrl` 会使旧 record 失效。

**403 `insufficient_scope` step-up（2026-07-28）**：当已认证请求收到 `403 Forbidden` 且 `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` 时，把 challenged scope 与配置 scope、该 token 已授予的 scope 及已 step-up 的 scope 求并集，写进 OAuth record 的 `stepUpScope`，并用这个并集走一次同一套浏览器授权（refresh 不能扩大 scope）；授权成功、连接恢复后自动重试原请求一次。自动 step-up 失败或用户拒绝时，原请求仍以失败返回。最多只对同一请求自动重试一次。

token、refresh token、expiresAt、动态注册的客户端信息与 discovery state 存在 `ctx.credentials` 的 record 中（key 为 `insky2005-dsh-mcp-client/oauth-<hash>`，hash 来自 serverName + 配置 URL，不含 secret）；不会写到配置或状态文本。连接被 401 拒绝但仍在有效期时，通过 refresh token 刷新后重试一次；`expiresAt` 已过时在下一次请求前主动刷新。refresh 失败会清掉不可用 token；下一次连接进入 `authorizing`，由 `/mcp-connector auth` 显式重新授权，不会自动弹浏览器。OAuth 的 bearer token 也复用于自动重连。`oauth` 不能与静态 `Authorization` header 同时配置；需要 `ctx.credentials` 和 DSH `webServer`，缺少时该 server 显示清晰的 `failed` 状态，不影响其他 server。 启动时如果这两个可选服务尚未挂载，插件会通过 Cordis 可选注入等待，服务就绪后再继续初始化，不会在启动顺序竞争时永久停在 `failed`。

### `/mcp-connector auth`

手动强制开始一次全新的 streamable-http OAuth 授权：

```text
/mcp-connector auth authx-mcp
```

即使当前 grant 仍然有效，这条命令也会清掉旧 token 并重新走授权流程，用于重新授权或切换账号；如果授权服务已有 SSO session，浏览器可能不需要再次输入密码。启动或自动重连本身不会打开浏览器；只有已经保存的 access token / refresh token 无法使用时，status 才显示 `authorizing` 提示。执行该命令后会打开授权 URL 并等待 DSH WebServer 回调，完成后自动重连并注册工具；可反复查看 `/mcp-connector status` 确认进度。超时会回到 `failed`，可以再次执行 `/mcp-connector auth`。

### `/mcp-connector logout`

清除某个 server 已保存的 OAuth 授权记录：

```text
/mcp-connector logout authx-mcp
```

与 `auth` 的“强制重新授权”不同，`logout` 会删除 `ctx.credentials` 中的整条 OAuth record（access token、refresh token、expiresAt、动态客户端注册信息和 discovery 状态等），用于授权失败或想换账号时先彻底清掉旧授权。它不打开浏览器，也不修改 `config.servers`；执行后关闭当前已认证的连接并进入被动的 `authorizing` 状态，之后运行 `/mcp-connector auth <serverName>`（或管理页的“授权”）就会从 discovery / 动态注册重新开始授权。浏览器中的身份提供方登录会话（cookie）不受此操作影响；若授权页自动沿用旧账号，需要在浏览器中退出该账号或使用另一个会话。若浏览器授权等待流程仍在进行，`logout` 会返回“OAuth authorization is already in progress”错误并保持现有流程，等待成功或超时后再清理。管理页 OAuth server 的“退出授权”按钮会在内联确认后通过同一个管理 API 的 `action: "logout"` 执行，成功后同样回到 `authorizing`（无授权 URL）。

## 工具命名

公开工具名与内置 MCP 客户端统一：

```text
mcp__<serverName>__<rawName>
```

合法且不超过 64 个字符时直接使用；含非法字符或超长时，先替换非法字符，再取前 51 个字符加 `_` 和 12 位 hex（`sha256(serverName + "\0" + rawName)` 的前 12 位）。发往服务器的仍然始终是原始 `rawName`。

工具参数、文本结果、结构化结果和图片投影都走 DSH 的 `createMcpToolDefinition()`；MCP 的 `isError: true` 结果会作为工具错误失败，而不会误报成功。

## Resources

每个连接成功的 server 都会通过 `ctx.mcpResources.register(serverName, provider)` 注册一个 resource provider，支持：

- `resources/list`
- `resources/templates/list`
- `resources/read`

profile 里挂载了 DSH 的 `mcp-resources` 服务时，它会提供三个共享工具，调用时用 `server` 参数指定本插件里的 serverName：

- `list_mcp_resources` — `{ server, cursor? }`
- `list_mcp_resource_templates` — `{ server, cursor? }`
- `read_mcp_resource` — `{ server, uri }`

列表不带 `cursor` 时由 MCP SDK 聚合所有页；带 `cursor` 时原样传给服务器。resource 操作与 tool call 共用 `toolCallTimeoutMs`，并响应调用方的取消信号；错误信息包含 server 名、方法和 URI。

注意事项：

- 服务器没有声明 `resources` capability 时，两个 list 请求返回空列表，`read_mcp_resource` 会返回可读错误。
- 读到的 resource 文本会进入模型上下文；它和工具结果一样都是服务器提供的不可信内容。二进制 `blob` 保留在 JSON canonical 结果里，DSH 渲染为长度描述，不会投影成原生图片/音频。
- v0.5 会订阅 `resources/list_changed`（server 声明 capability 时）；DSH 的 resource provider 每次 list/read 都直接向 server 请求，所以无需重建 provider，下一次 list 会看到新列表。不支持按 URI 的 `resources/subscribe` / `notifications/resources/updated`。
- profile 没有挂载 `mcpResources` 服务时，插件仍然提供 tools 和 `/mcp-connector status`，只是不注册 resource provider。

### 管理页的 Resources 列表

每张 server 卡片有“查看 resources”按钮。展开时浏览器调用管理 API `POST { revision, action: "listResources", serverName }`，该 action 对当前连接依次执行 `resources/list` 与 `resources/templates/list`（SDK 聚合所有分页），返回 `{ ok, action, serverName, resources, resourceTemplates }`。界面显示每个 resource 的 `uri` / 模板的 `uriTemplate`、`title` 或 `name`、`description`、`mimeType`；没有 capability 时显示空清单，服务不在 connected 状态或请求失败时显示错误。列表按需加载、不随 3 秒状态轮询刷新，使用清单里的“刷新”按钮重新拉取。该入口只展示清单，不读取 resource 内容（读取仍用 DSH 的 `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource` 共享工具或 `ctx.mcpResources`）；`listResources` 不改配置，也不触发插件重载。

## Prompts

MCP prompt 是**用户触发**的对话模板，不注册成模型工具，也不会自动进入上下文。使用 slash command 手动加载：

管理页每张 server 卡片也提供“查看 prompts”：按需发送 `POST { revision, action: "listPrompts", serverName }`，通过当前连接的 `prompts/list` 返回 `prompts` 清单并显示 `name`、`title`、`description` 与 `arguments`（参数名、是否 required、说明）；可刷新、空清单和错误可见。它只显示清单，不会加载 prompt，加载仍用下面的命令。

```text
/mcp-connector prompt <server> <prompt> [JSON arguments]
```

例如：

```text
/mcp-connector prompt demo greeting {"name":"Ada"}
```

只写 server 可以列出它提供的 prompts：

```text
/mcp-connector prompt demo
```

处理流程：

1. 调用 MCP 的 `prompts/list` / `prompts/get`。
2. 将返回的 messages 转成一条 **用户消息**（每条 MCP message 的 `[user]` / `[assistant]` 角色标签会保留在文本里）。
3. 通过 `agent.followup(createUserMessage(...))` 把这条消息排进对话。消息的 `source` 标记为 `kind: 'mcp-prompt'`，带上 `server`、`prompt` 和（如果有）`arguments`，避免把服务器内容当成 system prompt。
4. 命令本身的返回只是一句 UI 提示，不进入模型上下文。

注意：

- 可选 JSON arguments 必须是“键和值都是字符串”的 JSON 对象；语法或类型错误会作为命令错误显示。
- 服务器没有声明 `prompts` capability 时：列出 prompts 返回空列表，加载 prompt 返回可读错误。
- 非文本 prompt 内容：`image`/`audio` 只显示可读占位符（不附带原始 base64），`resource_link` 和嵌入文本 resource 会转成可读文本，嵌入的二进制 resource 只显示长度。
- prompt 内容是不可信的服务器提供文本；通过普通用户消息进入模型上下文，不是 system 指令。
- v0.5 会订阅 `prompts/list_changed`；`/mcp-connector prompt` 每次执行都重新 list，没有本地缓存需要更新。

## Elicitation（v0.4）

MCP server 可以在 tool call、resource 请求或 prompt 请求期间请求用户输入。本插件在 profile 存在 `ctx.userQuestions` 服务时：

- 在 client capabilities 中声明 `elicitation: { form: {}, url: {} }`。
- 处理 2026-07-28 的 `resultType: 'input_required'` 响应中的 `elicitation/create` form 或 URL 请求；SDK 的 `inputRequired` 驱动会收集 `inputResponses` 并重试原请求。
- 处理 legacy 2025 server 发来的 `elicitation/create` 请求。
- **URL mode**：通过 `userQuestions` 显示 Claude 风格的问题：header 为 `MCP server “<server>” wants to open a URL`，question 为 server 的 message，detail 为完整 URL，选项为 `Accept` / `Decline`。选择 `Accept` 后 host 用系统默认浏览器打开 URL（macOS `open` / Linux `xdg-open` / Windows `rundll32`）并返回 `accept`。detail 里的 URL 也可点击：它是 DSH `webServer` 上的一次性 token 路由（`/dsh-mcp-client/url-consent/<token>`），点击本身即算 `accept`（并关闭问题面板），随后 302 到 server 提供的 URL。两种方式都要求显式用户动作；token 只消费一次，目标 URL 存在服务端，不从 query 读取；只接受合法 `https:` 绝对 URL，非法协议会在询问用户前报错。没有 `webServer` 时 detail 退化为不可点击的 URL 文本，仍可用 Accept 自动打开。
- 2026 的 URL 流程里，server 可能在 out-of-band 完成前再次返回同一个 URL 的 `input_required`；同一顶层请求内已同意过的 URL 会复用 consent，**不再弹问题、也不重复打开浏览器**，直接自动返回 `accept`。返回 accept 后，工具 deadline 至少延长 `elicitationTimeoutMs`，给浏览器里的外部操作留时间。
- legacy 2025 URL（带 `elicitationId`）：用户 Accept 后会再显示一个 Claude 风格的等待问题：header 为 `MCP server “<server>” — waiting for completion`，question 为 server message，detail 为 URL 和 `Waiting for the server to confirm completion…`，选项 `Reopen URL` / `Cancel tool call`。收到 `notifications/elicitation/complete` 后自动关闭等待面板；原始 MCP 调用结束（成功或失败）时也会由请求生命周期信号自动关闭，不依赖通知一定会到达；`Reopen URL` 重新打开浏览器，`Cancel tool call`（或直接关闭等待面板）会中止原 MCP 工具调用并返回用户取消错误，不再只是隐藏等待 UI。2026 没有该通知，靠 `input_required` 重试推进，不显示这个等待问题。
- **2025-11-25 `URLElicitationRequiredError`（-32042）**：请求被这个 JSON-RPC 错误拒绝时，把 `data.elicitations` 里的 URL mode elicitation 逐条走同一个 URL 同意 UI；用户 Accept 后等待对应的 `notifications/elicitation/complete`（受 `elicitationTimeoutMs` 约束），再自动重试原请求一次。用户 Decline 或取消时保持原来的调用失败；等待面板仍提供 `Reopen URL` / `Cancel tool call` 的原有控制。2026-07-28 已移除该错误。
- 最多进行 **10** 轮 input-required 重试；超过后失败。
- `toolCallTimeoutMs` 是 MCP 请求等待超时；等待用户回答时**暂停**计时，回答后继续剩余时间。
- 每次 `userQuestions.ask` 的等待超时为 `max(elicitationTimeoutMs, 问题数 × elicitationQuestionTimeoutMs)`，取整到平台 timer 上限；超时会使该次 elicitation 失败。
- 通过 `ctx.userQuestions.ask(...)` 展示问题，并使用调用方的 agent 和 signal；调用方取消信号始终有效。

`requestedSchema` 的字段映射：

- `string` → 自由文本；带 `enum` / `oneOf`（含 `enumNames`）→ 单选 options。
- `number` / `integer` → 数字输入（校验数字/整数）。
- `boolean` → `Yes` / `No` 选项。
- 字符串数组（`items.enum` / `items.anyOf`）→ 多选。
- `required` 中未回答的字段会返回 `action: 'decline'`，不会自动用默认值或自动接受。全部必填已回答才返回 `action: 'accept'` 和 `content`。
- 无字段的 schema 会显示一个 Accept / Decline 确认问题。

限制：

- 回答非法（例如 number 字段输入非数字）会抛错并使原 MCP 请求失败；不会继续或自动接受。
- legacy（2025）elicitation 没有协议级请求关联信息，只能按该连接上当前 in-flight 请求的调用方 agent 归属。若同一连接同时有多个不同 agent 的请求在飞，会拒绝猜测并报错。
- URL 的“默认浏览器”是 DSH host 所在机器的默认浏览器，适用于 Desktop；远程 Web 部署可能在用户浏览器而不是 host 上，v0.4 暂未区分。
- 没有 `userQuestions` 服务时不安装 handler、不声明 elicitation capability，其它功能照常可用。

### URL-mode 真实 UI 验收

已在 DSH desktop 的真实 `userQuestions` 弹框中手动验收（2026-12-23）：

- `mcp__demo2026__elicit_url`：显示 `MCP server “demo2026” wants to open a URL` 和 `Accept` / `Decline`；Accept 后用默认浏览器打开 URL；server 再次返回同一 URL 的 `input_required` 时，不再重复弹框。
- `mcp__demo2025__elicit_url`：Accept 后显示 `waiting for completion` 等待面板；收到 completion notification 后自动关闭；`Reopen URL` / `Cancel tool call` 可用；后者会真正取消原始 MCP 调用。
- detail 里的 URL consent 链接点击后直接作为 `accept` 回答，并关闭原来的问题面板。

自动测试在 `test/integration.test.ts` 中覆盖同样的流程；版本号为 `0.12.0`。

### 2026-07-28 URL-mode 示例

仓库里的假 server 在 `modern` 模式下就是一份 2026 URL elicitation 示例，对应 `test/fake-server.ts` 的 `elicit_url` 工具。配置一个 modern 的 demo server 后调用它：

```yaml
- id: insky2005-dsh-mcp-client
  name: '@insky2005/dsh-mcp-client'
  config:
    servers:
      demo2026:
        transport: stdio
        command: node
        args: ['/absolute/path/test/fake-server.ts', 'modern']
```

```text
mcp__demo2026__elicit_url {}
```

实际流程：

1. server 返回 2026 `input_required`，里面是 `inputRequired.elicitUrl(...)` 的 `url` 请求，`requestState` 为 `stage=url:consent`。
2. 客户端显示 `MCP server “demo2026” wants to open a URL`，带 server message、完整 URL 和 `Accept` / `Decline`。
3. 用户选 `Accept`（或点击 URL）：客户端用默认浏览器打开 URL，并在重试时发送：

   ```json
   {
     "inputResponses": {
       "url": { "action": "accept" }
     },
     "requestState": "stage=url:consent"
   }
   ```

4. 假 server 模拟“用户还没完成”：250ms 后再次返回**同一个 URL** 的 `input_required`，`requestState` 为 `stage=url:wait`。
5. 客户端复用这次顶层请求内已同意的 URL consent，**不再弹问题或打开浏览器**，直接再返回 `accept`。
6. server 返回最终结果（假 server 的文本是 `{"state":"completed","view":...}`）。

2026-07-28 没有 `elicitationId`，也没有 `notifications/elicitation/complete`，所以这条路径没有 `waiting for completion` 等待屏；等待由 `input_required` 重试和同 URL consent 复用推进。

假 server 里对应的最小服务端逻辑：

```ts
import { inputRequired, inputResponse } from '@modelcontextprotocol/server'

server.registerTool('elicit_url', { description: 'Request a URL elicitation' }, async (ctx) => {
  const request = () => inputRequired.elicitUrl({
    message: 'Please open the authorization page.',
    url: 'https://example.test/authorize',
  })

  if (ctx.mcpReq.inputResponses === undefined) {
    return inputRequired({
      inputRequests: { url: request() },
      requestState: 'stage=url:consent',
    })
  }

  const view = inputResponse(ctx.mcpReq.inputResponses, 'url')
  if (view.kind !== 'elicit' || view.action !== 'accept') {
    return { content: [{ type: 'text', text: JSON.stringify({ state: 'stopped', view }) }] }
  }
  if (ctx.mcpReq.requestState<string>() === 'stage=url:consent') {
    await sleep(250, ctx.mcpReq.signal) // 模拟等待浏览器里的带外操作
    return inputRequired({
      inputRequests: { url: request() },
      requestState: 'stage=url:wait',
    })
  }
  return { content: [{ type: 'text', text: JSON.stringify({ state: 'completed', view }) }] }
})
```

当前 desktop profile 的 `demo` 和 `demo2026` server 都以 `modern` 模式运行；可以直接调用 `mcp__demo__elicit_url` 或 `mcp__demo2026__elicit_url` 看这个 2026 示例。另配了 `demo2025`（legacy 模式）作为对照：调用 `mcp__demo2025__elicit_url` 可看到 Accept 后的 `waiting for completion` 等待屏。`demo2025` 的 fake server 设置了 `FAKE_URL_DELAY_MS=5000`，让等待屏停留 5 秒；fake server 默认仍是 250ms。`demo` 本来就已经是 2026，所以它和 `demo2026` 界面完全一样，只是名字不同。

## Subscriptions（v0.5）

当 server 声明对应 `listChanged` capability 时，插件会按协商到的协议自动订阅变更：

- **2026-07-28**：SDK 在 connect 后发起 `subscriptions/listen`（filter 只启用 server 声明的 `toolsListChanged` / `promptsListChanged` / `resourcesListChanged`）。
- **2025-11-25**：注册 legacy 的 `notifications/tools/list_changed`、`prompts/list_changed`、`resources/list_changed`。
- 两种协议的变更通知共用一个重试机制：SDK 重新拉取列表（默认 300ms debounce），然后决定要不要更新插件状态。

实际处理：

- **tools/list_changed**：用最新的 `tools/list` 重新构建全部 DSH tool definitions，再同步**整组替换** `ctx.tools` 中这台 server 的注册——旧工具注销、新工具注册，`/mcp-connector status` 的工具数也同步更新。新列表构建失败不会留下半套工具；注册失败会尝试恢复旧集合，并记录 warning。
- **prompts/list_changed / resources/list_changed**：不需要重建本地对象。`/mcp-connector prompt` 和 DSH resource provider 每次调用都实时 list，收到的变更会在下一次调用时体现。
- 仅支持 list-changed 订阅；按 URI 的 `resources/subscribe` / `notifications/resources/updated` 不支持。
- v0.7 起连接断开由自动重连处理：新的 client generation 会重新打开 `listChanged` 订阅；taskIds 订阅则由 task follower 在重连后重开。`maxAttempts` 耗尽进入 `failed` 后不再重试。

假 server 可用 `list-changed` 模式验证：它声明 `listChanged`，并暴露 `mutate_tools` 工具，调用一次会注册/卸载 `dynamic_tool` 并发送 `tools/list_changed`。当前 desktop profile 的 `demo2026` 已加上 `list-changed` 和 `tasks` 参数；`demo2025` 已加上 `list-changed` 参数，可以直接调用 `mcp__demo2026__mutate_tools` 或 `mcp__demo2025__mutate_tools` 观察 `dynamic_tool` 的出现/消失；`demo` 是不带订阅的普通 2026 对照。测试还覆盖了 stdio 与 Streamable HTTP 的 modern 订阅、以及 legacy 通知。

## Tasks（v0.6）

已升级官方 SDK 到 2.6.0，并接入 MCP `2026-07-28` 的 **Tasks 扩展**（`io.modelcontextprotocol/tasks`）以及 `2025-11-25` 的 legacy Tasks 语义：

- client 在 2026 请求的 capabilities 中声明 `io.modelcontextprotocol/tasks`。按 2026-07-28 Tasks 扩展的 *Supported Methods*，只有 `tools/call` 可以返回 `resultType: "task"`；插件通过 SDK 的 Tasks 扩展处理它的 `CreateTaskResult`。其它方法（`tools/list`、`resources/read`、`prompts/get` 等）若返回 `resultType: "task"`，按规范作为该请求的无效响应失败。 2026-07-28 modern 请求的 `clientCapabilities` 只保留 `extensions`；2025-11-25 legacy 的顶层 `capabilities.tasks` 只在 legacy `initialize`/legacy 连接上声明，不会混入 modern 请求（包括 `server/discover` 探测）。
- 插件按 `pollIntervalMs` 用 `tasks/get` 轮询，直到 `completed` / `failed` / `cancelled`。
- `completed` 的 `result` 按普通 `CallToolResult` 返回给 DSH；`failed` / `cancelled` 让工具调用失败。
- `status: input_required` 时，把 `inputRequests` 交给同一个 `ctx.userQuestions` 流程（目前支持的 input 方法为 `elicitation/create`），再用 `tasks/update` 提交 `inputResponses`；已回答的 input key 会持久化，重启恢复后仍去重。
- 调用方取消、`toolCallTimeoutMs` 到期，或无法回答 input 时，best-effort 发送 `tasks/cancel`，原工具调用失败。
- 整个等待仍受 `toolCallTimeoutMs` 约束（断线重连等待期间暂停计时）；长任务请把这台 server 的超时调大。
- **taskId 持久化**：创建 task 时立即把 `(serverName, taskId, era, label, status)` 写入 DSH `storageDomain` 的 `dsh_mcp_client_tasks` / `tasks` 表；轮询到新状态会更新记录，completed 的最终 `CallToolResult` 也保留在记录里。重启后、以及自动重连成功后，server 都会自动恢复未终结 task 的轮询；同一进程里仍在跟随的 task 会被去重。旧 tool call 不会复活，恢复结果用 `/mcp-connector tasks [taskId 或 serverName 片段]` 查看；未配置 `storageDomain` 时退化为仅内存。
- **通知**：2026 连接在拿到 taskId 后发送 `subscriptions/listen`（filter 为 `taskIds: [taskId]`）并接 `notifications/tasks`；2025 legacy 也接可选的 `notifications/tasks/status`。通知只当作唤醒信号，随后仍用 `tasks/get` 校验快照并继续轮询 fallback；订阅失败或 server 不发通知不影响任务。
- v0.6 **不把 MCP task 映射为 DSH job**（`ctx.jobs`）；决策和取舍见 [ADR 0001](adr/0001-tasks-extension.md)。

### 2025-11-25 legacy Tasks

- client 在 2025 连接上声明 legacy `tasks.list` 和 `tasks.cancel` capability（不声明 task-augmented 的入站 elicitation/sampling request）。
- 只有同时满足 `server.tasks.requests.tools.call` 存在、且 tool 的 `execution.taskSupport === 'required'` 时，才把 `tools/call` 改为带 `task: {}` 的 task-augmented 请求；`optional` 仍走普通调用。
- server 返回 `CreateTaskResult`（`{ task: { taskId, status, ttl, pollInterval, ... } }`）后，按 `pollInterval` 用 `tasks/get` 轮询。
- 见到 `input_required` 时调用 `tasks/result`；server 在此期间发来的普通 `elicitation/create` 请求（`_meta` 带 `io.modelcontextprotocol/related-task`）沿用同一个 `ctx.userQuestions` 流程；响应会回带同一个 related-task metadata。`tasks/result` 最终返回原始请求的 `CallToolResult`。
- caller 取消或 `toolCallTimeoutMs` 到期时 best-effort 发送 `tasks/cancel`。
- 2025 `tasks/list` 已实现（cursor 分页，上限 64 页）；用 `/mcp-connector task-list [serverName 片段]` 查询声明了 `tasks.list` 的 legacy server。
- SDK 2.6 对 legacy Tasks 只有 wire types、没有 runtime，因此这条路径由 `legacy-tasks.ts` 的 zod schema 和自定义 `request(request, schema)` 适配。
- 测试使用 `test/legacy-task-server.ts`（低层 stdio `Server`，支持 `legacy_task_echo` 的 required task 流程，以及 `legacy_task_input` 经 `tasks/result` 触发的 elicitation）。

假 server 的 `tasks` 模式提供 `task_echo` / `task_input` / `task_fail` / `task_slow` 工具，可用于手动验证 2026 的完成、`input_required`、失败与取消。当前 desktop profile 的 `demo2026` 已同时启用 `list-changed` 和 `tasks`。2025 legacy 的 fake server 是 `test/legacy-task-server.ts`，用 `node test/legacy-task-server.ts` 的 stdio server 可验证 legacy 路径；当前 desktop profile 的 `demo2025tasks` 已配置它，可直接调用 `mcp__demo2025tasks__legacy_task_echo` / `mcp__demo2025tasks__legacy_task_input`。

## `/mcp-connector tasks`

查看持久化的 MCP task 记录（不需要进入模型上下文）：

```text
demo 3f9c... [completed] task_echo (2026-12-23T...Z) — task-complete
demo 1a2b... [working] task_slow (2026-12-23T...Z)
```

可带 `rawInput` 作为 taskId 或 serverName 的片段过滤。重启恢复后的最终结果也在这里。

## `/mcp-connector task-list`

查询支持 2025-11-25 `tasks/list` 的 legacy 连接：

```text
demo: 2 tasks
  e2d1... [completed]
  8b3f... [working]
```

可带 serverName 片段过滤；server 没有声明 `tasks.list` 会显示 not supported。2026 Tasks 扩展没有 `tasks/list` 方法。

## 同名 server 与冲突

同一个 `serverName` 只能归一个 MCP 插件管：

- 如果内置 `mcpManager.list()` 中已有同名条目（包括仍在清理的），**只跳过这一台**，标记为 `conflict`，并提示先到 **设置 → MCP**（或 **插件 → 连接器 → 自定义 MCP 服务器**）中删除，再在本插件配置里添加。其他 server 照常工作。
- 如果注册工具时发现同名公开工具已被别的插件占用，会撤销这台 server 本次已经注册的全部工具，标记 `conflict` 并关闭连接。
- 如果 `mcpResources.register()` 因同名 resource provider 失败，同样会回滚这台 server 的 tools，并显示资源注册冲突。
- profile 里没有内置 manager 时自动跳过 manager 冲突检查。

## `/mcp-connector status`

读取内存中的连接状态，不进入模型上下文，也不持久化：

```text
demo: connected, 3 tools
off: disabled
remote: reconnecting (attempt 2/10), next retry at 2026-12-23T11:54:01.000Z — ...ECONNREFUSED...
secure: authorizing — open https://auth.example.test/authorize?...
authx-mcp: conflict — serverName "authx-mcp" 已被内置 MCP manager 使用。...
```

状态包括 `disabled`（配置里 `enabled: false`，未连接）、`connecting`、`connected`（已启用的工具数）、`reconnecting`（attempt/maxAttempts、下一次重试时间、最近错误）、`authorizing`（OAuth 授权 URL，可选）、`failed`（可读原因）以及 `conflict`（冲突提示）。无 URL 的 `authorizing` 表示需要运行 `/mcp-connector auth <serverName>` 开始授权；出现 URL 表示浏览器授权流程已启动，URL 可用于手动继续。

不带参数时只显示状态摘要。`/mcp-connector status <serverName>` 会精确匹配一个已配置 server，显示状态行后列出当前已注册的公开 tool 名：

```text
demo: connected, 3 tools
Tools:
  - mcp__demo__echo
  - mcp__demo__add
  - mcp__demo__pid
```

该清单直接读取当前 DSH tools 注册视图中 `mcp__<serverName>__` 前缀的名称；未知 serverName 会返回错误。

## 生命周期与错误处理

- 工具、`/mcp-connector status`、`/mcp-connector prompt` 和 resource provider 的 disposer 都由 `ctx.effect` 管理；插件卸载/重载时先注销 resource provider、工具与命令，再 `client.close()`，stdio 子进程随 transport 关闭。
- 某一台 server 连接失败不会让整个插件失败，也不会影响其他 server；失败原因进入 `/mcp-connector status`。初次连接失败与已建立连接断开走同一套有界退避，连接对象和资源/命令注册保留，恢复后补注册工具；凭据引用更新也可立即触发重连。
- 每次工具调用、resource 请求或 prompt 请求都用插件自己的可暂停计时器实现 `toolCallTimeoutMs`；取消信号始终合并进 SDK 请求。等待用户回答 elicitation 时暂停这个计时器，改用 `userQuestions` 的动态等待预算，回答后恢复剩余时间。超时和取消都会稳定地 reject，错误里带有 server 名和请求对象名。
- 客户端握手显式使用 `versionNegotiation: { mode: 'auto' }`，同时支持 `2026-07-28` 和 `2025-11-25` 协议。v0.4 在 `userQuestions` 服务存在时声明 `elicitation: { form: {}, url: {} }`；否则 capabilities 仍是 `{}`。

## 开发

需要 Node 24（仓库根目录的 `.nvmrc` 已写入 `24`）。本仓库是一个 npm workspace，包含 `packages/mcp-client-core` 和 `packages/dsh-mcp-client`。在仓库根目录执行：

```sh
source ~/.nvm/nvm.sh
nvm use
npm install
npm run build      # 依次构建 core 与 DSH 适配包
npm run typecheck
npm test           # core standalone + DSH integration 测试
npm run accept:core # 在空目录只安装 core tarball，独立启动并调用工具
```

Core（`packages/mcp-client-core/src`）包含 `session.ts`（SDK 连接、重连、请求期限、elicitation、Tasks、OAuth 协议）、`runtime.ts`（多 server 自运行入口）、`config.ts`、`task-record.ts` 和 `oauth.ts`。DSH 适配包（`packages/dsh-mcp-client/src`）包含 `index.ts`（插件入口）、`config.ts`、`config-transfer.ts`、`connection.ts`（DSH 的配置解析、凭据和资源执行适配 facade）、`templates.ts`、`tools.ts`、`prompts.ts`、`elicitation.ts`、`status.ts`、`connector-command.ts`、`server-admin.ts`、`url-consent.ts` 与 DSH OAuth callback broker。Core 不得 import 任何 `@deepseek-ai/*` 包；架构测试会检查边界。

DSH 适配包的测试使用官方 SDK 写的假 MCP server（`packages/dsh-mcp-client/test/fake-server.ts`）：`modern` 只接受 2026 协议，`legacy` 走旧协议，并覆盖 resources、prompts、elicitation、Tasks 与 listChanged；HTTP 由 `createMcpHandler` / `legacyStatelessFallback` 提供。`test/oauth-server.ts` 与 `test/legacy-task-server.ts` 覆盖 OAuth 与 legacy Tasks。

发布前先在仓库根目录构建并测试，再分别打包：`npm pack --workspace @insky2005/mcp-client-core --pack-destination dist` 和 `npm pack --workspace @insky2005/dsh-mcp-client --pack-destination dist`。DSH 插件的 tarball 应包含 `lib/`、`cordis.patch.yml`、`locale/*.json`、`icon.svg`、`README.md` 和 `CHANGELOG.md`。发布时先发布 core，再发布依赖它的 DSH 包；当前版本已发布到 npm：<https://www.npmjs.com/package/@insky2005/dsh-mcp-client>。
