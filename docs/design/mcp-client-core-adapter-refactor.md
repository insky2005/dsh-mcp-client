# dsh-mcp-client 重构方案：可独立运行的 MCP Client Core 与 DSH 适配层

- 状态：已实施并完成验证（2026-12-24）
- 日期：2026-12-24
- 基线：v0.11.0
- 范围：先定义架构边界与迁移路径，不实施行为变更
- 目标已经确认：将 MCP Client Core 做成其他 Agent 宿主可直接依赖、也可脱离 DSH 独立运行的库

## 1. 结论

把当前插件按**职责**而不是按文件类型分成两层：

- **MCP Client Core**：与宿主无关的 MCP 客户端。管理连接、请求、协议协商、重连、发现、elicitation、OAuth 与 Tasks 的生命周期。
- **DSH 适配层**：实现 DSH 插件入口，把 core 的能力投影为 DSH tools、resources、prompts、命令、管理页和状态；同时把 DSH 服务通过端口提供给 core。

依赖只能由外向内：`DSH 适配层 -> MCP Client Core -> @modelcontextprotocol/client / Node`。core 不导入任何 `@deepseek-ai/*` 包，也不知道 `Context`、`Agent`、`userQuestions`、`webServer`、`credentials` 或 DSH 的 tool 名称。

抽离 core 的目的不是把 DSH 插件内部的目录整理干净，而是形成**其他 Agent 宿主可以直接复用、并且不依赖 DSH 就能运行的 MCP 客户端**。自建宿主或可扩展的宿主不应该被迫依赖 DSH 的插件模型、服务、配置 schema 或 UI 类型。

因此，目标形态是**两个真实可消费的交付单元**（包名暂定）：

- `@insky2005/mcp-client-core`：独立发布、独立安装的库，有自己的 package.json、exports、依赖和版本；对 DSH 没有运行时或类型依赖。它自带可独立执行的生命周期和最小默认宿主，不是只能被 DSH 调用的内部模块集合。
- `@insky2005/dsh-mcp-client`：现有 DSH 插件包，只负责把 core 接入 DSH；它依赖 core 的公开入口，core 不反向依赖它。

两个包可以在同一个仓库中用 workspace 管理，以便原子地修改和测试；但“同一仓库”不等于“同一个包”。其他宿主不能通过 DSH 包的内部路径引用 core，也不应该为了使用 core 安装 DSH 的 peer dependencies。若为了降低单次改动量而先做内部目录分层，它只能是迁移手段，不能是最终交付边界。

**“自运行”意味着不只抽出 class 和类型。** core 要能由一个普通 Node 进程直接创建、启动、停止，自己拥有连接和重连循环、定时器、取消、任务恢复与 OAuth 状态机；它不能把启动权或生命周期交给 Cordis，也不能要求宿主先实现所有 DSH 能力才可用。没有 elicitation 处理器、持久化存储或 UI 时，基础 tools 调用仍应可以工作；只有依赖这些能力的特性才不启用或明确报错。

## 2. 现状判断

当前代码已经能工作，主要能力也都具备；重构不是推倒重写。问题集中在几处职责重叠：

| 位置 | 当前同时承担的事情 |
|---|---|
| `src/connection.ts`（1590 行） | SDK client/transport 选择与重建、重连退避、请求超时与取消、工具/resource/prompt 调用、elicitation 上下文、两代 Tasks 的轮询与恢复；还直接依赖 DSH 的 `Agent`、`McpResourceProvider`、`scrubbedParentEnv`、task store 和 OAuth 接线 |
| `src/index.ts`（702 行） | Cordis 生命周期、服务可选注入、DSH tool 注册与冲突恢复、resource provider 注册、斜杠命令、管理 API、OAuth callback 注册、凭据更新监听 |
| `src/elicitation.ts` | MCP elicitation 请求的协议处理与 DSH `userQuestions` 的表单/URL 交互混在一起 |
| `src/oauth.ts` | OAuth 协议流程本身基本不依赖 DSH 包，但直接面向 DSH credentials record 和 `webServer`/callback 的抽象；协议实现与宿主接线仍是一个模块 |
| `src/task-store.ts` | Task 数据模型、key 与 2026 输入去重语义，和 DSH `storageDomain` 的 domain/table 定义放在一起 |
| `src/status.ts` | 连接状态模型、DSH 注册冲突等集成状态，以及命令渲染、命令定义放在一起 |
| `src/config.ts`、`src/templates.ts`、`src/config-transfer.ts` | DSH 配置 schema、`${credential:...}` 解析、导入导出和外部配置形状，都是适配层职责，不应下沉为 MCP 协议概念 |

一些文件虽然没有直接 import DSH 包，也不能据此归为 core：`oauth.ts` 的接口形状、`server-admin.ts` 的 HTTP 路由和 `server-admin.ts` 所操作的配置 revision 都是 DSH 插件行为。反过来，`connection.ts` 虽然大多数代码只和 SDK 打交道，仍因几处 DSH 类型和回调而无法独立成为客户端。

因此，**分层的第一原则是所有权清晰，而不是“没有 DSH import 的文件都搬进 core”**。

## 3. 目标与非目标

### 目标

1. core 能作为一个独立库被普通 Node 进程直接启动：无需安装或用 Cordis 加载 DSH，就能构造、连接、调用、重连、处理 elicitation、恢复 task 和执行 OAuth 流程。
2. DSH 的配置、命名、注册、命令、管理页、存储和 UI 交互都只存在于适配层。
3. core 与适配层之间只通过显式接口和事件协作，不通过 DSH 类型、闭包回调或可变内部状态互相穿透。
4. 现有用户能力、配置格式、公开工具名、命令、管理 API、重试与取消语义、持久化数据都保持不变。
5. 用自动检查防止依赖方向回退，并让 core 可以主要用 fake ports 做测试。

### 非目标

- 不增加 MCP 能力，不支持按 URI 的 `resources/subscribe` 或 `toolLoading: on-demand`。
- 不修改配置字段、默认值、错误文案、状态文案、命令参数、管理 API 路径和响应格式。
- 不重做管理页 UI，不改变 `client.js` 的浏览器协议。
- 不新增 Cordis 服务，不建立通用插件框架或通用事件总线。
- 不在其他 Agent 宿主里实现 UI 或完整 agent；交付可直接运行的 core 和最小宿主，其他宿主负责自己的工具注册、对话与展示。
- 不对 `@modelcontextprotocol/client` 做 fork；SDK 仍是协议实现的基础。

## 4. 目标结构与依赖方向

```text
                  Agent 宿主
   自建 Agent / 扩展宿主 / 独立运行 / DSH 插件
                      │
          各宿主自己的适配与组合代码
    （DSH adapter 只是其中一种，不进入 core）
                      │ 只用 core 的公开入口、事件与端口
   packages/mcp-client-core（可独立安装并运行）
     McpClient 生命周期与多 server runtime
     session · 请求期限/取消 · reconnect · discovery
     elicitation 协议 · Tasks 状态机 · OAuth 协议
     最小默认宿主与可选的内存实现
                      │
        @modelcontextprotocol/client + Node 内置模块
```

实际落地的目标形态如下（保留职责内聚，不为了目录整齐把状态机拆散）：

```text
packages/
  mcp-client-core/             独立发布的库，不依赖任何 DSH 包
    src/index.ts               公开 API、类型与事件
    src/runtime.ts             多 server 的启动、停止、发现与事件分发
    src/session.ts             一个 server 的连接、重连、请求、Tasks 与 elicitation 编排
    src/request-lifecycle.ts   请求期限、暂停/恢复与取消
    src/reconnect.ts           有界退避时间计算
    src/connection-state.ts    协议连接状态（不含宿主注册状态）
    src/config.ts              规范化服务配置与默认值
    src/elicitation.ts         elicitation 期限策略
    src/oauth.ts               discovery、DCR、PKCE、token、refresh 与 host callback 端口
    src/task-record.ts         Task 数据格式、key 与内存默认 store
    src/legacy-tasks.ts        legacy Tasks wire schema
    src/redactor.ts / errors.ts / url-open.ts
  dsh-mcp-client/              现有 DSH 插件（第一个宿主适配器）
    src/index.ts               DSH 组合根、注册协调与插件生命周期
    src/connection.ts          Core 的 DSH facade：配置解析、凭据模板、env 与资源执行
    src/config.ts              Config schema；继承 Core 配置类型并添加 DSH 字段
    src/config-transfer.ts     导入导出
    src/templates.ts           凭据模板解析
    src/elicitation.ts         userQuestions 与 URL consent
    src/oauth.ts               DSH callback broker
    src/task-store.ts          storageDomain 的 Task 持久化
    src/tools.ts / prompts.ts / status.ts / commands / server-admin.ts / url-consent.ts / url-open.ts
  mcp-client-cli/              可选薄 CLI；本轮未新增，`McpClient` 已提供自运行入口
```

实际落地时，`session.ts` 仍是单 server 的有状态聚合点；请求期限与退避计算已拆成独立模块，但 Tasks 和重连周期仍与连接状态共享同步原语，保留在同一聚合内而不是为拆而拆。Core 的入口全部通过包 exports 提供，DSH 包不引用 core 私有文件。

core 包必须提供能直接启动整个客户端的入口（例如 `createMcpClient(...).start()`），而不是只有供 DSH 拼装的 `McpConnection` 类。自运行入口接收 core 自己的配置模型，自己管理多个 server、生命周期和事件；没有 UI 也可以列出 server/tools 并调用工具。它不包含 LLM、会话或 agent loop，也不替其他宿主决定展示与工具注册方式。CLI 只是使用这个入口的一层薄壳，不是自运行能力的前提。

DSH 适配器只能依赖 core 包的公开 exports，不能依赖 core 的内部文件；core 不得导入 DSH 适配器、DSH 包、`client.js` 或任何 `@deepseek-ai/*` 包。DSH 的 `index.ts` 只做该宿主的组合根，不承载 MCP 协议逻辑。

## 5. 两边各拥有什么

### MCP Client Core

- 拥有规范化后的客户端配置模型（`McpServerSpec`）：transport 与端点、client 身份、请求/重连策略、认证方式及协议所需参数。它不是 DSH 的 `Config` schema。
- 拥有自己的启动/停止生命周期和多 server runtime：普通 Node 进程可以创建它并调用 `start()` / `stop()`，无需 Cordis 的 `apply`、effect 或任何 DSH 服务；连接循环、定时器和取消都属于它。
- 拥有凭据的使用契约：何时读取 token、过期时间、401 后是否刷新并重试、认证失败如何处理；具体从哪里读取和保存由端口决定。
- 提供不依赖 DSH 的最小运行入口和可选默认实现（例如内存 task store、直接回调式的 elicitation 处理器），让基础 tools 调用不要求宿主先实现完整平台。
- 选择并重建 transport；管理 SDK client generation；协商协议版本与能力。
- 管理一个 server 的连接状态：连接、断开、有界退避重连、立即重连、授权中、失败；处理旧 generation 的迟到回调。
- 执行 MCP 请求：请求期限、暂停/恢复期限、取消、错误归类，以及连接丢失后的恢复。
- 执行 `tools/list`、`tools/call`、资源读取/列表、prompts 列表/获取。
- 处理 `listChanged` 通知，把发现的快照作为事件交给宿主。core 不注册任何 DSH tool。
- 维护 elicitation 的协议部分：capability、`input_required` 轮次、关联请求上下文、`related-task` metadata、URL 等待与请求完成。具体向用户展示什么由端口实现。
- 维护 2026 与 legacy Tasks 状态机：创建、轮询、input 问答、取消、通知仅作唤醒、断线后继续、重启后恢复和去重。
- 执行 OAuth 协议：元数据、动态客户端注册、PKCE、state/iss 校验、换取与刷新 token、401 后一次刷新重试。宿主只负责记录、回调和展示。

### 随 core 交付的最小自运行宿主

- 用 core 的公开 API 创建多个 server session，启动/停止整个客户端并转发事件。
- 提供一个不依赖 DSH 的普通调用入口：传入服务列表，就能连接、列出 tools、调用工具；不自带 LLM、会话或 agent loop。
- 缺省且非必要的端口用内存/直接回调实现，或明确表示该能力未启用；不伪装成持久化，也不要求 DSH 的存储、问题 UI 或 WebServer。
- 这是“core 能自运行”的验收对象。可选的 `mcp-client-cli` 只是薄薄包住这个入口，不能把自运行能力放在 CLI 里才成立。

### DSH 适配层

- DSH 的 `Config` 校验、默认值、未知字段、server 名冲突、凭据模板、凭据变更事件、配置导入导出和 revision 检查。
- `enabled` 与 `disabledTools`、`mcp__<server>__<name>` 命名、冲突检测、tool 定义的构建和事务式替换。
- `ctx.tools`、`ctx.mcpResources`、commands、`configEditor`、`webServer`、`credentials`、`storageDomain` 的接入。
- 用 `ctx.userQuestions` 展示表单/URL 询问，用 DSH 浏览器打开能力、URL consent 链接和 daemon 生命周期。
- 将 core 的 OAuth record 映射到 DSH credentials，注册 DSH callback 路由并打开授权 URL。
- 把连接状态投影为页面/命令需要的结果，补充 `disabled`、注册冲突、tool 数等联调状态。
- `client.js` 的管理页、轮询和 API 调用。

### 状态不能混用

core 的连接状态只描述协议连接，例如 `connecting / connected / reconnecting / authorizing / failed`。`disabled` 是配置决定，不是连接状态；`conflict` 是 DSH 注册失败，不是 MCP 状态；连接成功但 tool 数为 0 也不等于注册了 0 个 tool。

因此现在导出的 `ServerState` 不能原样搬进 core。适配层应维护自己的展示状态，并保留现有导出和渲染结果。core 只提供连接事实，tool 数量由适配层根据自己实际注册的结果计算。

## 6. core 与宿主之间的最小契约

端口应当按真实能力定义，而不是把 DSH 服务换个名字。这些是**可选的宿主能力**，不是使用 core 的前置条件：没有 UI 也能调用普通 tools；没有持久化存储仍可工作，但 task 跨重启恢复等能力不可用；没有 elicitation 处理器就不声明对应能力。只有宿主提供了某能力，core 才声明或启用依赖它的协议行为。建议的核心端口如下；具体字段可在实施时收窄，但语义要保留：

| 端口 | core 需要它做什么 | DSH 侧的实现 |
|---|---|---|
| `ServerSpecProvider.resolve()` | 每次连接/重连前取得一份已经解析的 server spec | 读当前配置，解析凭据模板，计算 stdio 的 scrubbed env；不得只解析一次 |
| `ElicitationPort` | 把一次 MCP elicitation 变成用户答案，并报告是否在等外部 URL | `answerElicitation`、`ctx.userQuestions`、URL consent、浏览器 |
| `TaskStorePort` | 读取、写入 task 快照和已回答 input 的 key | `storageDomain` 的 `dsh_mcp_client_tasks` domain |
| `OAuthCredentialStore` | 读取和修改结构化 OAuth record | DSH credentials record；key 的计算规则留在适配层 |
| `OAuthInteractionPort` | 展示授权 URL、等待一次回调、接受一次回调结果 | DSH `webServer` 的预路由、callback 路由和浏览器打开 |
| 事件/观察者接口 | 报告状态、已发现工具、资源/prompt 变化、警告 | 触发 DSH 的注册、冲突处理和界面刷新 |

表里的“DSH 侧的实现”只是第一个适配器。其他宿主可以换成自己的存储、问题 UI、回调 HTTP 服务和事件消费；自运行入口则提供最小可用的实现。宿主不应该为了拿到一条连接而实现 admin、commands、UI 或 `Agent` 类型。

### 配置与凭据：核心拥有语义，适配层拥有来源和存储

**配置和凭据不能被整体划给某一层。** 要把“客户端运行时需要什么”和“宿主怎样保存、展示、编辑它”分开：

| 归属 | 配置 | 凭据 |
|---|---|---|
| **MCP Client Core** | 规范化的 `McpServerSpec`：transport、已解析的端点/进程参数、client 身份、请求期限、重连策略、认证配置 | 认证的使用规则和 OAuth 协议状态：token 是否过期、何时 refresh、401 是否重试一次、回调校验、需要持久化的 token/discovery/DCR 数据 |
| **DSH 适配层** | DSH `Config` schema、字段名与默认值、`enabled` / `disabledTools`、导入导出、管理页与 revision | `ctx.credentials` 的读写、record key 与保存格式、`${credential:...}` 模板解析和变更事件、把当前 secret 交给 core 的 redactor |

所以：**不把 DSH 的 `Config` 和 `ctx.credentials` 搬进 core，但 core 必须有自己稳定、明确的配置模型和凭据使用规则。** 适配层每次连接前把 DSH 配置解析为当前的 `McpServerSpec` 并通过端口提供；core 不读取 DSH 配置存储，也不解析凭据模板。OAuth 的 record 内容与流程归 core，DSH credentials 中的存放位置由适配层决定。若没有这层区分，core 就会直接依赖 DSH 的 schema 或 credentials 服务，重新形成耦合。

几条必须保持的语义：

1. **请求上下文由 core 管理，适配层只消费。** 当前 `Agent` 用于把 elicitation 归到发起请求的对话。core 改用一个不透明的 `RequestContext`：调用方传入，core 在发起请求时绑定，elicitation 时传回。适配层从自己的映射取得 `Agent`。旧协议没有请求关联时“多个活动请求无法唯一归属”的判断仍由 core 做，core 只是不知道这个对象叫 Agent。
2. **core 返回协议对象，不返回 DSH 对象。** 例如 resources 交给适配层的是 MCP list/read 结果，由适配层包装为 `McpResourceProvider`。core 不实现 DSH provider，也不调用 `ctx`。
3. **凭据解析是每次建立连接时发生的。** core 不解析 `${credential:...}`，也不缓存解析后的 secret。DSH 适配层通过 `ServerSpecProvider` 提供当前快照，并负责把 secret 列表交给 core 的通用 redactor；core 在状态和错误中继续脱敏。
4. **stdio 环境策略在 DSH 侧。** `scrubbedParentEnv()` 是 DSH 的隔离策略，不应当出现在 core 的 transport 构造里。适配层提供最终 `env`，core 只按这份 spec 启动子进程。
5. **工具名是 DSH 的公开命名，不是 MCP 名。** core 只认 server 内的原始 tool 名；`mcp__...`、截断与哈希、conflict 和 disabledTools 都在适配层。
6. **任务持久化结构属于 core 的数据契约。** 任务的 key、状态、`answeredInputKeys`、结果结构及恢复语义由 core 定义；适配层只负责 CRUD。为避免丢数据，现有 domain 名、表名、key 形式和字段不得改名。
7. **OAuth 回调和 credentials record 是 DSH 兼容契约。** core 不拼 DSH 的路由，也不理解 DSH credential key；适配层保持当前 callback 路径形状和 record key 不变。

建议的调用效果是：连接成功后 core 发出“已发现工具快照”，适配层过滤 `disabledTools`、生成公开名并注册；注册全部成功或回滚后，适配层把结果反映到自己的状态里。core 不接收 `onReconnected` 这类让宿主反过来修改连接的回调，也不暴露 `setToolCount`。适配层只通过 `session.reconnect()` 一类的命令控制 core，通过事件接收变化。

## 7. 关键流程在重构后怎么走

### 连接、重连与列表变化

1. 适配层决定该 server 是否存在、是否启用、是否有注册冲突；停用和冲突不应该创建 core session。
2. 适配层创建 `McpSession`，给它 spec、端口和配置策略，订阅状态事件。
3. core 建连、协商、发现；重连时重新向 spec provider 取配置，再生成新 client generation。
4. 收到发现快照或 list change 后，适配层重建并替换自己的 DSH 工具注册。替换失败的恢复逻辑留给适配层。
5. core 只报告连接与发现事实，不根据 DSH 注册成功与否改变协议连接状态。

### Elicitation

1. core 收到 `elicitation/create` 或 task 的 `input_required`。
2. core 解析来源请求和期限策略，调用 `ElicitationPort`，把不透明请求上下文、可取消信号及超时相关信息一起传入。
3. 适配层显示 DSH 表单/URL consent，返回标准 MCP `ElicitResult`；core 负责轮次、响应封装、`related-task` metadata、等待和取消。
4. URL 打开能力、用户问题时序和界面文案留在适配层；“是否还可以继续等、是否延长整个调用期限”仍由 core 决定。

### Tasks

core 内部的 task runner 负责轮询、退避等待、通知唤醒和任务终态转换。`TaskStorePort` 只是存储入口。适配层的命令和 UI 读取 core 的数据模型，不自行判断 MCP task 状态。断线、手动重连、插件重载和进程重启后仍由 core 的同一套 task runner 去重和恢复。

### OAuth

core 负责协议状态和 token 使用；需要持久化时调用凭证端口，需要用户授权时调用交互端口。适配层产生回调 URL、注册 DSH 路由，把一次回调结果交还 core 校验/换 token，并把凭据写进 DSH credentials。显式授权、被动刷新、清除凭据、credential record 更新触发的行为都保持现状。

## 8. 依赖规则

| 从哪里 | 允许依赖 | 禁止依赖 |
|---|---|---|
| `packages/mcp-client-core/**` | `@modelcontextprotocol/client`、必要的 `zod`、Node 内置模块、core 内部 | 任何 `@deepseek-ai/*`、Cordis `Context`、`dsh-mcp-client` 包、`client.js`、UI 代码 |
| `packages/dsh-mcp-client/**` | `@insky2005/mcp-client-core` 的公开 exports、DSH/Cordis 包、Node 内置模块、UI API 类型 | core 的私有文件、把 DSH 类型塞进 core 的共享类型 |
| `packages/mcp-client-cli/**`（可选） | core 的公开 exports | DSH 包或 core 内部文件 |

除了 import 检查，还应加一个简单的架构测试：扫描 core 的静态 import，出现 `@deepseek-ai/`、DSH 适配器包或 `client.js` 就失败；再用一组内存 fake ports 跑 core 的连接、elicitation、task、OAuth 流程，确保它不依赖 DSH 运行时。不要引入“共享 utils”作为绕过边界的通道；纯错误和 redaction 可以放 core，DSH 专用格式化放适配层。

另外要有**安装层面的边界测试**：把 core 打成一个 tarball，在临时的空目录里只安装 core 和它自己的依赖，用几十行只 import core 的 Node 程序连接测试 server、列工具、调用工具、停止。目录里不能出现 DSH 的包或 peer dependency，不能通过相对路径访问 DSH 仓库文件。这个测试证明 core 是可交付、可自运行的，而不只是本仓库里“看起来没有 import DSH”。

## 9. 必须保持不变的兼容面

- MCP 能力：stdio / Streamable HTTP，2025-11-25 与 2026-07-28，tools、resources、prompts，elicitation，list change，OAuth，自动重连和两代 Tasks。
- 配置 schema、默认值、未知字段错误、serverName 规则、凭据模板、enabled/disabledTools。
- 公开 tool 名格式与 64 字符截断哈希；发给 server 的始终是原始 tool 名；冲突时的 all-or-nothing 行为。
- 命令 `/mcp-connector ...` 及所有子命令、状态文本、重连 attempt/nextRetryAt 展示、退出授权和手动重连的被动/主动语义。
- 管理 API 的路径、同源/revision/header 校验、`action` 请求与响应，以及配置导入导出格式。
- elicitation 的期限算法、取消、URL consent 复用、`input_required` 最多轮次、`related-task` metadata。
- `dsh_mcp_client_tasks` domain 名与版本、task key、字段与已有记录的恢复；OAuth credentials key、callback 路径形状与已有授权。
- 插件卸载的清理顺序和范围；可选服务晚挂载时仍能工作；一个 server 失败不影响其他 server。
- 包根现有导出（包括 `McpConnection`、`Config`、类型与 `renderPromptMessages`）在本轮不删除。旧 `McpConnection` 可逐步变为兼容 facade；是否长期保留为公开 API 另行决定。

## 10. 迁移步骤

每一步都以行为等价为前提，先加 seam，再搬代码；不同时改协议行为和模块边界。

### 第 0 步：锁定基线

确认当前 main 上 `npm test`、`npm run typecheck` 通过，记录包根导出和配置/命令/API 行为。把现有集成测试当作回归基线，不先重写测试期望。按仓库版本约定，实施代码前确定下一版本并推进版本号；本方案文档本身不发布。

**退出条件：** 有一份可重复的行为基线，后续每一步都能跑同一组关键场景。

### 第 1 步：建立独立包、公开边界与端口

把仓库组织成 workspace：现有插件进入 `packages/dsh-mcp-client`，新建 `packages/mcp-client-core`。core 有自己的 package.json、exports、依赖和版本；DSH 包只通过 core 的公开入口依赖它，不能相对路径穿包。先在 core 中定义纯数据模型、端口、事件和 `createMcpClient()` / `start()` / `stop()` 的生命周期契约，不移动复杂运行逻辑，也不把 DSH 类型放进任何共享类型。

**退出条件：** 两个包可以独立安装、类型检查和构建，core tarball 的依赖中没有 DSH；反向 import 检查和依赖边界测试能够拦住违规引用；每个端口都有明确的 DSH 适配实现计划。

### 第 2 步：移动纯部分

先把错误分类、legacy task schema、task record 模型、redaction 等无宿主逻辑的部分放到 core。把 task domain 的创建/存储保留在适配层，把 task record 和状态机语义移到 core。状态模型拆成 core 的连接状态和适配层的展示状态。

**退出条件：** core 中不再出现 `storageDomain` 或 DSH 命令类型；现有 task 数据能原样读取。

### 第 3 步：拆 OAuth 与 elicitation 的接口

把 OAuth 的协议流程与 DSH credentials / callback 接线分开，再拆 elicitation 的协议相关性与 DSH 问题 UI。先以包装适配器接入旧入口，避免一次改动同时改变行为。

**退出条件：** 同一组 OAuth、刷新、登出、URL/form elicitation 回归通过；core 不再引用 `Agent`、`userQuestions`、`webServer` 或 credentials record 类型。

### 第 4 步：拆连接与 Tasks

把最重的 `connection.ts` 分成 session、request controller、reconnect 和 task runner，并在 core 公开入口上完成 `createMcpClient()` 的自有生命周期和多 server runtime。保留原来的 `McpConnection` 兼容入口作为 DSH 适配层 facade，所有现有调用先走 facade，再逐步让 DSH 适配器直接使用新的 core runtime。优先搬“请求期限/取消 → 恢复 → 发现变化”这些已有测试覆盖的路径，最后搬任务恢复。补齐随 core 包交付的最小自运行入口及其可选内存/直接回调实现。

**退出条件：** 连接状态、重试预算、工具替换、elicitation 暂停期限、断线和重启后的 task 恢复均与原行为一致；旧导出还能编译；在空目录只安装 core 就能启动、列工具、调用并停止，不依赖 DSH。

### 第 5 步：收拢 DSH 适配代码

把 index 的 server registry、注册协调、命令、管理和生命周期拆到适配层；`index.ts` 只做组合。把 `client.js` 继续留在浏览器管理页边界，不引入 core。

**退出条件：** 适配层是唯一出现 DSH 服务名、公开工具名和配置语义的地方；插件行为无变化。

### 第 6 步：加上依赖闸门并清理

启用静态边界测试，删除迁移期不再需要的 re-export/副本，更新开发文档和模块索引。完成全量测试、类型检查、打包和本地 tarball 安装验收，再按发布约定整理提交与版本。

**退出条件：** 依赖检查在故意加入反向 import 时确实失败；构建产物的公开入口与安装后能力均通过验收。

## 11. 测试与验收

除现有 `test/` 外，迁移时应固定以下回归矩阵：

- 两种 transport、两种协议 era 的握手和一份基本 tool/resource/prompt 调用。
- 初次连接失败、重连退避、手动 reconnect、工具列表变化及替换失败回滚。
- 工具名碰撞、拒绝服务名冲突、disabled/disabledTools、凭据引用变更后的重建。
- form/URL elicitation、超时、取消、多活动请求、`input_required` 轮次与 `related-task`。
- 2026 与 legacy Tasks 的轮询、取消、断线中续跑、进程重启后按同一 taskId 恢复、回答去重。
- OAuth 被动刷新、显式授权、回调 state/iss 校验、登出、401 重试、credentials record 更新。
- 插件卸载清理、可选 DSH 服务稍后挂载、管理 API 的授权/同源/revision 校验、配置导入导出。
- **core 自运行验收**：在临时空目录只安装 core tarball，不安装任何 DSH 包；用普通 Node 入口创建 runtime，连接一个 stdio 测试 server，列工具、调用工具并停止。再验证没有 elicitation/持久化端口时基础能力可用，注入可选端口后对应能力启用。
- **第二宿主验收**：写一个只依赖 core 公开 API 的最小宿主，自己提供请求上下文、工具展示和端口实现；它不 import DSH、Cordis 或本仓库内部文件。它证明的是 core 真能被其他 Agent 宿主嵌入，而不只是 DSH 测试通过。

验收标准不是“目录里有了 core”，而是：core 的测试不启动 DSH、不加载 Cordis，安装清单中也没有 DSH 依赖；空目录中的 core 自运行入口能完成连接和工具调用；DSH 和其他测试宿主通过同一个公开 API 使用 core；DSH 测试与现有能力、持久化数据和展示文本没有非预期变化。core 一旦导入 DSH 类型，或启动仍需 DSH，CI 即失败。

## 12. 主要风险与处理

| 风险 | 处理 |
|---|---|
| 把 DSH 能力简单套一层通用接口，最后 core 到处是 `Agent` 之类的“泛化洞” | 端口按真实能力定义；请求上下文保持不透明，DSH 类型只出现在适配层 |
| 拆分时改变超时、取消、重连时序，表面能力不变但边界条件回归 | 先写回归，后移动代码；一次只搬一条职责；保留兼容 facade |
| Task 恢复或 OAuth 凭据因搬 model 丢数据 | domain/table/key、callback 路径和 record 字段视为冻结契约，适配层只做映射 |
| 为了“纯 core”重写 Tasks 或 OAuth，引入功能变化 | 先搬实现、替换依赖，不做协议重写；SDK 仍作为底层 |
| 只拆出类型和文件，启动仍靠 DSH（例如生命周期、调度、配置加载留在适配层），导致 core 不能真正复用 | 把 start/stop、runtime、定时器和默认宿主列为核心职责；空目录只安装 core 的自运行测试作为硬验收 |
| 两个包的依赖、发布顺序和 DSH 安装验收互相影响 | core 先发布并固定 semver，DSH 包声明正式依赖；分别 `npm pack`，再做 DSH tarball 安装验收；不在同一版本里混做行为变化 |
| 依赖边界只在文档里，后续被便捷 import 绕过 | 加入静态 import 测试、fake ports 的 core 测试和第二宿主最小接入测试，作为合并条件 |

## 13. 已确认的方向与仍待确认的事项

已确认：

1. **core 是独立交付的库和运行时**，不是 DSH 包里的内部目录；它必须能在普通 Node 进程里自行启动、停止和运行，不安装、不加载 DSH。
2. **DSH 是第一个宿主适配器**。核心能力与公开契约先由 core 定义，DSH 通过公开入口实现注册、UI、配置与凭据存储；不能反过来把 DSH 的需求固化成 core 的接口。
3. **公开入口兼容只约束现有 DSH 包**：旧的 `McpConnection` 等根导出可以保留为过渡 facade；core 自己的公共 API 不继承这些 DSH 概念。

实施结果：仓库已改为 npm workspace；`packages/mcp-client-core` 为独立包（`McpClient` / `createMcpClient`、`McpSession`、配置模型、连接状态、Tasks、OAuth 与 elicitation 协议），`packages/dsh-mcp-client` 作为宿主适配层只依赖、复用 core 的公开入口。Core 的边界测试检查源码与依赖中无 DSH 引用；公开入口测试、host 提供的 elicitation 端口测试以及空目录只安装 core tarball 的独立启动、列工具、调用、停止验收均通过；DSH 现有集成测试作为行为回归基线。发布名称和是否额外提供薄 CLI 仍可在发布时调整，不影响已建立的边界。
