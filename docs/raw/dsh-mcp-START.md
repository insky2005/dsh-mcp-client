# dsh-mcp 独立插件 — 实现方案

> 基线：本机 DSH `0.3.0-rc.4` · `@modelcontextprotocol/client@2.2.0`
> 调研日期：2026-12-22（v5：发布时机确定为「先本地 / tarball 验证」）
> 状态：**方案讨论稿，尚未开始写代码**。文中代码为骨架示意，未编译、未运行、未验证。

---

## 0. 一句话

做一个**独立的 DSH 插件**，它自己用官方 MCP SDK 连接外部 MCP 服务器，把 MCP 的 tools 桥接成 DSH 的模型工具。

它不是内置 `@deepseek-ai/dsh-mcp-client` 的补丁，是一条并行的独立实现。

### 已经定下来的事

| 项目 | 决定 |
|---|---|
| 路线 | **独立 bundle**，插件自己持有 MCP 连接 |
| npm 包名 | **`@insky2005/dsh-mcp-client`**（公共 npm 上尚未被占用；账号 `insky2005` 已登录） |
| 插件行 id | **`insky2005-dsh-mcp-client`** |
| 配置位置 | 插件自己的 `config.servers`（写在 profile 用户 patch 里；Settings 表单只显示 `.volatile()` 字段，v0.1 不打算做 volatile，改配置走 patch / `configEditor`） |
| v0.1 范围 | **只做 Tools + `/mcp-status`** |
| 公开工具名前缀 | **`mcp__<serverName>__<rawName>`**（与内置统一，不再用 `dshmcp__`） |
| 与内置 manager 同名 server 冲突 | **不允许**：拒绝加载该 server 并提示 —— 先从内置 manager 删除，再用本插件添加 |
| 技术栈 | **TypeScript**（源码 `src/*.ts`，构建到 `lib/`） |
| v0.1 transport | **`stdio` 和 `streamable-http` 都要支持**（见附录 B） |
| 开发 Node | **Node 24**（已用 nvm 安装 `v24.24.0`；当前 shell 默认还是 22，见 7.1） |
| 发布时机 | **先本地 / tarball 验证**；验证通过之前不 publish 到 npm |

---

## 1. 定位与边界

### 1.1 是 MCP client

DSH 作为 host，连外部 MCP 服务器 → 把服务器的 tools 暴露给模型。

不是 MCP server（把 DSH 能力暴露给别人），那是 `dsh-cua-mcp` 的路线，完全不同。

### 1.2 独立 = 自己拥有连接

| 自己做 | 直接用 DSH 的 |
|---|---|
| 创建官方 SDK 的 `Client` + transport | `ctx.tools.register()` —— 把工具注册给模型 |
| 服务器的配置、连接寿命 | `createMcpToolDefinition()` —— MCP 工具结果 → DSH 工具定义、规范值、图片投影 |
| 工具发现、命名、注册 | `ctx.effect` / `ctx.on` 的生命周期管理 |
| 调用、超时、取消 | `ctx.commands.register()` —— `/mcp-status` |
| （以后）资源、prompt、elicitation 映射 | `ctx.userQuestions.ask()`（以后 elicitation 用） |

**明确不用**：

- `ctx.mcpClientHost` / `ctx.mcpManager` **用来建连接** —— 那是内置 MCP 客户端的连接宿主。它创建 `Client` 时把 `capabilities` 写死为 `{}`，拿不到我们要补的能力。
  （唯一的例外是**只读查询**：用 `ctx.get('mcpManager')?.list()` 看有没有同名 server，做第 6.1 节的冲突检查。）
- 内置的 `@deepseek-ai/dsh-mcp-client` 的插件行本身 —— 不挂它，只有我们自己这一条连接。

### 1.3 和内置 MCP 方案共存

- 规则：**一台 MCP 服务器只能归一个 MCP 插件管。**
- 现在 profile 里的 `mcp-server-authx-mcp`（`authx-mcp`）仍由内置 manager 管。**不要**把 `authx-mcp` 也写进我们的 `servers` 配置。
- 如果要接管它：先把 profile 里那条 `mcp-server-authx-mcp` 行停用/删除，再在我们的配置里加同名条目。不要两边同时配。
- 工具名前缀已统一为 `mcp__`（和内置一样），所以**同名 server 会直接撞工具名**（`mcp__<name>__<tool>`）。因此要「先删后加」，并且插件启动时做同名检查（见第 6 节）。
- 别的插件（例如 npm 上的 `dsh-mcp`）如果也注册同名工具，DSH 工具注册表对同作用域重名是直接抛错；我们的 registration 冲突检查应当能给出可读错误。

---

## 2. 已核实的现状（别再猜）

- DSH 版本 `0.3.0-rc.4`（`cordis_inspect` → `Runtime.getVersion`）。
- 安装位置：`/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/`。
- 官方 MCP SDK：`@modelcontextprotocol/client`、`server`、`core` 均为 **2.2.0**。
- DSH 的 `dsh-mcp-client` 创建 `Client` 时：

  ```ts
  new Client({ name: 'dsh-mcp-client', version: '0.0.1' }, {
    capabilities: {},
    versionNegotiation: { mode: 'auto' },
    ...
  })
  ```

  注意：SDK 自己的默认 negotiation 是 `legacy`；DSH 显式选了 `auto` 才能协商 `2026-07-28` 并回退旧协议。**我们自己建 Client 时必须显式传 `versionNegotiation: { mode: 'auto' }`。**

- 内置能力缺口（README + 源码确认）：prompts、MRTR/elicitation、`subscriptions/listen`、Tasks、MCP Apps；`capabilities` 为 `{}`，没有 elicitation 路径。
- 内置工具命名：`publicToolName(serverName, rawName)`，见第 5 节。
- DSH 工具注册表**同作用域重名直接抛错**；内置 `mcp-client` 的 `serverName` 预留只约束它自己的实例。
- npm 上的名字情况：
  - `dsh-mcp` 已被 ArvinQi 占用（`1.18.2`，管理界面 + tool search，MIT，`capabilities: {}`，无 prompts/elicitation/tasks）。
  - `dsh-mcp-client` 已被占用（`0.0.1`）。
  - `@insky2005/dsh-mcp-client` 在公共 npm 上返回 404 → **可用**。
- 本机 profile：`~/.dsh/profiles/desktop`，已装 `@deepseek-ai/dsh-mcp-manager/server` 行 `mcp-server-authx-mcp`。
- 此前为浏览器访问 npmjs 的 Cloudflare 问题：已注册账号 `insky2005` 并完成 npm 登录；`npm whoami --registry=https://registry.npmjs.org` 返回 `insky2005`。
- 本机 `~/.npmrc` 的 registry 现在是 `https://registry.npmjs.org` 并带 `_authToken`。

---

## 3. 架构

```
DSH Host（desktop profile）
│
├─ 内置 mcp-manager / mcp-client（不动）        ← authx-mcp 归它管
│
└─ 我们的 bundle：@insky2005/dsh-mcp-client
    cordis.patch.yml  → 插入一行：id=insky2005-dsh-mcp-client
    lib/index.js      ← 由 src/*.ts 构建（tsc）
    src/
      index.ts         export name, inject, Config, apply(ctx, config)
      config.ts        服务器配置校验（servers 字典）
      connection.ts    一台服务器一个 Client：connect、dispose
      naming.ts        publicToolName(serverName, rawName)
      tools.ts         tools/list → 注册；tools/call 转发
      status.ts        /mcp-status 命令
    locale/{zh,en}.json
    icon.svg
    test/fake-server.ts   官方 SDK 写的假 MCP server
```

数据流：

```
apply(ctx, config)
  for each [serverName, serverCfg] of config.servers:
      validate serverName / fields
      冲突检查（内置 manager 已有同名？→ 拒绝这个 server）
      new Client({name:'insky2005-dsh-mcp-client', version}, {
          capabilities: {},                    // v0.1 不声明任何能力
          versionNegotiation: { mode: 'auto' },
      })
      await client.connect(transport)
      const { tools } = await client.listTools()   // 分页由 SDK 处理（listTools 默认聚合所有页）
      for each tool:
          def = createMcpToolDefinition(ctx, {
                    name: publicToolName(serverName, tool.name),
                    rawName: tool.name,
                    description: tool.description ?? '',
                    inputSchema: tool.inputSchema,
                    outputSchema: tool.outputSchema,
                    taskRequired: tool.execution?.taskSupport === 'required',
                    call: (args, execution) => client.callTool(
                             { name: tool.name, arguments: args },
                             { signal: execution.signal, timeout: toolCallTimeoutMs }),
                  })
          disposeTool = ctx.tools.register(def)
  ctx.commands.register({ name: 'mcp-status', ... })
  ctx.effect(...) → 卸载时 close client + 注销所有工具 + 注销命令
```

v0.1 简化点：**不做自动重连**。连接断开就标记状态为 error，工具调用会失败；改配置或重载插件重来。重连、凭据模板、OAuth 留到后续版本。

---

## 4. 配置设计（v0.1）

写在 profile 的用户 patch 里（`~/.dsh/profiles/desktop/cordis.patch.yml`）——注意别手改，正常应通过 `configEditor`（`ctx.configEditor.edit`）改；Settings 表单只显示 `.volatile()` 字段，v0.1 不打算声明 volatile，所以不指望 Settings 里能编辑。验证阶段可以先用 profile 用户 patch 或开发用的 `--patch`。

```yaml
- id: insky2005-dsh-mcp-client
  name: '@insky2005/dsh-mcp-client'
  config:
    servers:
      demo:
        transport: stdio
        command: node
        args: ['/absolute/path/test/fake-server.js']
      remote:
        transport: streamable-http
        url: 'http://127.0.0.1:3333/mcp'
        headers: {}
```

字段（沿用内置名字，便于用户迁移认知）：

| 字段 | 必填 | 默认 | 含义 |
|---|---|---|---|
| `servers.<name>` | — | `{}` | 键就是 `serverName`，需匹配 `^[A-Za-z0-9_-]{1,32}$` |
| `transport` | 是 | — | `stdio` 或 `streamable-http` |
| `command` / `args` / `env` / `cwd` | stdio 必填 command | — | 子进程启动 |
| `url` / `headers` | streamable-http 必填 url | — | 端点 |
| `toolCallTimeoutMs` | 否 | `60000` | 单次 tools/call 超时 |

v0.1 不支持：OAuth、`${credential:...}` 模板、`toolLoading: on-demand`、reconnect 配置、`enabled` 开关。

`cordis.patch.yml` 只做插行，配置默认值留给 `Config` schema：

```yaml
- insert:
    - id: insky2005-dsh-mcp-client
      name: '@insky2005/dsh-mcp-client'
      config:
        servers: {}
```

字段校验：`serverName` 必须匹配 `^[A-Za-z0-9_-]{1,32}$`；同一份配置里名字不能仅大小写/`-`/`_` 不同（避免以后的凭据引用冲突）；未知字段报错。

---

## 5. 工具命名

**与内置统一，用 `mcp__` 前缀**：

```
mcp__<serverName>__<rawName>
```

规则照内置 `publicToolName(serverName, rawName)` 的合法化逻辑（自己实现一份，不 import 内置 package 的内部源文件）：

```ts
function publicToolName(serverName: string, rawName: string): string {
  const joined = `mcp__${serverName}__${rawName}`
  const normalized = joined.replace(/[^A-Za-z0-9_-]/g, '_')
  if (normalized === joined && normalized.length <= 64) return normalized
  const hash = createHash('sha256').update(`${serverName}\0${rawName}`).digest('hex').slice(0, 12)
  return `${normalized.slice(0, 51)}_${hash}`
}
```

- 合法且 ≤64 字符 → 原样 `mcp__server__tool`。
- 有非法字符或超长 → 规范化后取前 51 字符 + `_` + 12 位 hex（`sha256(serverName + "\0" + rawName)` 的前 12 位）。
- 哈希输入是 `(serverName, rawName)`，不含前缀。
- 发往服务器的始终是原始 `rawName`；公开名只用于 DSH 的模型工具名。

**因为前缀和内置一样，同名 server 会撞**：两个插件都连一台叫 `foo` 的 server，会都试图注册 `mcp__foo__<tool>` —— DSH 的 `ctx.tools.register` 对同作用域重名直接抛错。因此必须做第 6 节的冲突检查：发现内置 manager 已有同名 `serverName` 就**拒绝加载该 server**，并提示用户「先从内置 manager 删除后，再用本插件添加」。

## 6. 生命周期与错误处理（v0.1 的要求）

- **注册归 ctx**：工具、命令的 disposer 由 `ctx.effect` 管；插件卸载/重载时全部撤销。
- **关闭连接**：`ctx.effect` 的清理回调里 `await client.close()`；stdio 子进程随 transport 关闭。
- **启动失败**：某个 server 连接失败 → 不使整个插件崩、不使其它 server 失效；把失败原因存到状态里，`/mcp-status` 能看到。
- **工具调用失败**：抛出的错误要给出可读信息（含 server 名、tool 名）；`isError` 的 MCP 结果照 `createMcpToolDefinition` 的约定处理。
- **取消 / 超时**：把 `execution.signal` 和 `AbortSignal.timeout(toolCallTimeoutMs)` 合成一个 signal 传给 `callTool`。
- **stdio 环境清洗**：不能把所有 `process.env` 传给子进程；用 DSH 的 `@deepseek-ai/dsh-subprocess` 导出的 `scrubbedParentEnv()`（内置 mcp-client 就是这么做的），再合并用户配的 `env`。
- **不持久化插件私有状态**：v0.1 的 `/mcp-status` 直接读内存里的连接状态即可。

### 6.1 同名 server 的限制与提示（已定）

因为工具名前缀统一为 `mcp__`，**同名 server 一定会撞**。所以规定：

> 同一个 `serverName` 只能归一个 MCP 插件管。如果内置 manager 已经有这个名字，本插件**拒绝加载该 server**，并提示用户「先从内置 manager 删除后，再添加」。

实现要点：

- 启动每个 server 前，先看内置 manager：`ctx.get('mcpManager')?.list()`（`McpManagedServerView[]`，每项有 `name` 与 `status`）。若已有同名条目（含 `configured: false` 但仍在清理的）→ 跳过这个 server，状态标成 `conflict`。
- 还要防工具级冲突：注册前用 `ctx.tools.get(publicName)`（或直接捕获 `ctx.tools.register` 抛出的重名错误）检查，命中就撤掉该 server 这次注册的全部工具，并记录冲突原因。
- 配置里自己两个条目同名 → 配置校验就报错。
- **提示要给可操作的文案**，例如：

  ```text
  跳过 demo：serverName "demo" 已被内置 MCP manager 使用。
  请先在 设置 → MCP（或 插件 → 连接器 → 自定义 MCP 服务器）中删除它，再在本插件配置里添加同名 server。
  ```

- `/mcp-status` 要把这类 server 显示成 `conflict`，并带上面那句提示。
- 不是直接停掉整个插件：只跳过冲突的这一台，其它 server 照常连。

> 这里的 `ctx.mcpManager` 是**只读查询**（`list()`），不是用它的连接宿主 —— 我们不用 `ctx.mcpClientHost.mount`。
> 如果某个 profile 没装内置 manager（`ctx.get('mcpManager')` 为 undefined），跳过这项检查即可。

`/mcp-status` 的最初形态：

```text
demo: connected, 3 tools
remote: failed: connect ECONNREFUSED 127.0.0.1:3333
authx-mcp: conflict — serverName 已被内置 MCP manager 使用，请先删除内置条目
```

`ctx.commands.register` 的 handler 返回 `{ kind: 'success', text }` 或 `{ kind: 'error', text }`；命令输出**不会**进入模型上下文。

---

## 7. 目录与清单（下一步要建的文件）

技术栈：**TypeScript**。源码放 `src/`，构建到 `lib/`；DSH 加载 `lib/index.js`。

```
dsh-mcp-client/
  package.json
  tsconfig.json
  cordis.patch.yml
  src/index.ts
  src/config.ts
  src/connection.ts
  src/naming.ts
  src/tools.ts
  src/status.ts
  lib/                      ← 构建产物（发布包含）
  locale/zh.json, locale/en.json
  icon.svg
  README.md
  test/fake-server.ts       ← 假 MCP server（官方 SDK）
  test/*.test.ts
```

构建建议：`tsc -p tsconfig.json` 输出 ESM 到 `lib/`。仓库里配 `"type": "module"`、`moduleResolution: "bundler"`（或 `nodenext`）；`prepack` 跑构建，发布的是已编译的 `lib/`。

**生态惯例（调研所得）**：官方文档把插件称作「导出一个 `apply` 函数的 TypeScript 模块」——**TypeScript 是社区主流**。已装的两个真实社区插件（`dshmarket`、`dsh-qoder-connect`）都用 `typescript` + `tsdown` + `vitest`，产物 `lib/index.js`。但官方随附的 host-only 模板（`dsh-doc` 的 `templates/decoration`、`templates/mcp`）是**零构建的纯 JS**（`index.js`、无 scripts、无 devDependencies）。两种都被接受：**功能简单/配置型用纯 JS，带 Host 逻辑和测试的插件用 TS**。我们这个项目选了 TS，构建工具用 `tsc` 就够（`tsdown` 主要用于还带 Client 前端 bundle 的插件）。Node 22.23 的 `--experimental-strip-types` 只够跑开发期测试，不要依赖它发布。

`package.json` 关键点：

```json
{
  "name": "@insky2005/dsh-mcp-client",
  "version": "0.1.0",
  "type": "module",
  "license": "MIT",
  "main": "lib/index.js",
  "exports": {
    ".": "./lib/index.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": ["lib", "cordis.patch.yml", "locale/*.json", "icon.svg", "README.md"],
  "engines": { "dsh": "^0.3.0-rc.4" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "dependencies": { "@modelcontextprotocol/client": "2.2.0" },
  "peerDependencies": {
    "@deepseek-ai/cordis": "^4.2.1",
    "@deepseek-ai/dsh-tools": "0.3.0-rc.4",
    "@deepseek-ai/dsh-commands": "0.3.0-rc.4",
    "@deepseek-ai/dsh-mcp-client": "0.3.0-rc.4",
    "@deepseek-ai/dsh-subprocess": "0.3.0-rc.4"
  },
  "devDependencies": {
    "@deepseek-ai/cordis": "^4.2.1",
    "@deepseek-ai/dsh-tools": "0.3.0-rc.4",
    "@deepseek-ai/dsh-commands": "0.3.0-rc.4",
    "@deepseek-ai/dsh-mcp-client": "0.3.0-rc.4",
    "@deepseek-ai/dsh-subprocess": "0.3.0-rc.4",
    "typescript": "^5.9.0", "@types/node": "^24.0.0"
  },
  "publishConfig": { "access": "public" }
}
```

- **不要 `private: true`**（要发布）；`--access public` 或 `publishConfig.access`。
- **内置 `@deepseek-ai/*` 只写 `peerDependencies` + `devDependencies`，绝不写 `dependencies`** —— 否则会从 npm 装出第二份 DSH 运行时。运行时由 DSH 安装解析。peer 和 dev 写同样的版本（`peerDependencies` 同时进 devDependencies，供类型检查和本地测试）。
- `engines.dsh` 存在时它**独占**版本检查，DSH peer 范围可忽略；但保留 peer 仍有助于 npm/pnpm 解析。
- 公开 npm 上各 `@deepseek-ai/dsh-*` 有 `0.3.0-rc.4` 版本（带 `.d.ts`），所以类型检查/测试可装 devDeps；本地 `npm install` 若装不到，用 DSH 安装目录里的包做路径映射。
- `engines.dsh` 写 `^0.3.0-rc.4`（rc 要带后缀）。
- locale 要有真实的 `meta.title` / `meta.description`；icon 36×36 透明底。
- 开发期间先用本地目录 / tarball 安装，不急着 publish。

### 7.0 发布 = 最后一步（已定：先本地 / tarball 验证）

v0.1 的目标是「本机装得上、跑得通」，**不是先发 npm**。顺序：

1. `npm install` → `npm run build` → 得 `lib/`
2. 先本地目录安装验证（见下）
3. 再做 `npm pack` → 用 `.tgz` 安装，确认 `files` 没漏东西
4. 验收标准（第 8 节）都过 → 才 `npm publish --access public`
5. 发布后 DSH 里再装一次（从 npm 装，不是目录）

安装验证路径：

1. 「插件 → 添加插件 → 安装第三方插件」填这个目录的绝对路径
2. 插件行显示正常
3. 新会话里输入 `/mcp-status` 能看到内容
4. 修改代码后：先 `npm run build`，看是否热重载（不生效就重启用或重启 DSH）

tarball 验证：

```sh
npm pack                 # 生成 insky2005-dsh-mcp-client-0.1.0.tgz
dsh plugin --profile desktop add ./insky2005-dsh-mcp-client-0.1.0.tgz
# 或在「插件 → 添加插件 → 安装第三方插件」填 .tgz 的绝对路径
```

`npm pack --dry-run` 先确认包里有：`lib/`、`cordis.patch.yml`、`locale/*.json`、`icon.svg`、`README.md`。

### 7.1 开发用 Node 24（nvm）

- 本机 nvm 已有 `v24.24.0`；**当前 shell 默认还是 `22.23.2`**。
- 进入项目目录前先切：

  ```sh
  source ~/.nvm/nvm.sh
  nvm use 24          # 或 nvm use v24.24.0
  node -v             # 期望 v24.24.0
  ```

- 可以在项目根放一个 `.nvmrc`，内容写 `24`，之后 `nvm use` 不带参数即可。
- 当前 `~/.nvm/alias/default` 是 `22`；**这点文档只提醒，不改你的 nvm 全局默认**。要不要把默认切到 24 由你自己做。
- 说明：DSH 的运行时不看你 shell 的 Node —— Desktop 用的是 Electron 自带 Node（24.22）；shell 里的 Node 24 只影响 `npm install` / `tsc` / 测试 / 假 MCP server 的启动。
- `@modelcontextprotocol/client@2.2.0` 声明 `engines.node >= 20`，Node 24 没问题；`@types/node` 配 `^24`。

---

## 8. v0.1 验收标准

- [ ] **stdio** 能连一个假 MCP server（官方 SDK 写），`/mcp-status` 显示 connected + tool 数
- [ ] **streamable-http** 能连一个假 MCP server（本地起一个 HTTP 端点），同样显示 connected + tool 数
- [ ] 同一个插件里一条 stdio + 一条 streamable-http 同时工作，互不影响（混合配置）
- [ ] `tools/list` 的工具都出现在模型工具列表里，名字是 `mcp__<server>__<tool>`
- [ ] 模型调用其中一个工具成功，文本结果回来
- [ ] 工具调用被取消/超时，不留下悬挂 promise
- [ ] `isError` 的 MCP 结果被正确当成失败
- [ ] 一个 server 连不上时，其它 server 仍正常、状态里能看出失败原因
- [ ] 卸载插件：连接关闭、工具消失、命令消失
- [ ] 重名：我们配置里 `serverName` 重复 → 校验报错；与内置 manager 同名 → 跳过该 server + 提示文案（`/mcp-status` 显示 conflict）
- [ ] 2026-07-28 和 2025-11-25 两种协议服务器都能连

测试场景：

| 场景 | 验证点 |
|---|---|
| 新协议 server（2026-07-28） | 走 `server/discover`，请求带版本/能力 `_meta` |
| 旧协议 server（2025-11-25 等） | `initialize` 回退可用 |
| 两个 server 同时 | 互不影响；一个挂另一个还在 |
| 一个 stdio + 一个 streamable-http | 两种 transport 同插件共存，状态各自正确 |
| streamable-http 连不上 / 返回 401 | 可读错误，不拖垮其它 server |
| 工具列表为空 | 无工具注册也不报错 |
| 服务器返回错误 | 可读错误；不会误报成功 |
| 卸载 / 重载 | 没有残留子进程、工具、监听器 |

---

## 9. 之后的里程碑（不在 v0.1）

- **v0.2 resources**：`ctx.mcpResources.register(server, provider)`，一个 provider 的 `request()` 支持 `resources/list`、`resources/templates/list`、`resources/read`。DSH 自带三个共享工具。
- **v0.3 prompts**：`client.listPrompts()` / `getPrompt()`；`/mcp-prompt` slash command 或选择器；不注册成模型工具。结果通过 `agent.followup(...)` 作为用户消息进入会话。
- **v0.4 MRTR / elicitation**：`resultType: 'input_required'` → `ctx.userQuestions.ask()` → 带 `inputResponses` 重试原请求；只在该声明时才在 capabilities 里声明；限制轮数、超时、取消。
- **v0.5 subscriptions**：`client.listen(filter)`（modern）与 `listChanged`（legacy）分支；更新后原子替换工具注册。
- **v0.6 tasks**：官方扩展 `io.modelcontextprotocol/tasks` 与 2025-11-25 legacy Tasks；先写 ADR，接 DSH 的 job 生命周期。
- **之后**：OAuth、凭据模板、自动重连、on-demand tool loading、`enabled` 开关、管理 UI。
- **1.0**：留到对外 API 与行为稳定后再发；不再因为增加一个功能就跳到 1.0。
- **不做**：Roots、Sampling（2026-07-28 已弃用）；MCP Apps（独立工程）；任何自动批准 elicitation。

---

## 10. 已定事项与风险

**全部待定项已拍板，可以开工。**

1. **前缀 `mcp__`**：与内置统一，`mcp__<serverName>__<rawName>`。
2. **同名 server**：不允许；拒绝加载并提示先从内置 manager 删除（见 6.1）。
3. **技术栈**：TypeScript。
4. **transport**：v0.1 同时支持 `stdio` 和 `streamable-http`（不再是二选一）。
5. **开发 Node**：24（nvm 装好了 `v24.24.0`）。
6. **发布时机**：**先本地 / tarball 验证** —— 用「插件 → 添加插件」安装本地目录，或 `npm pack` 出 `.tgz` 后用 `dsh plugin add ./xxx.tgz` 安装；验收全过之后再 `npm publish --access public`。

风险提醒：

- **工具重名**：前缀与内置统一，同名 server 必然撞工具名 —— 必须做 6.1 的冲突检查；`ctx.tools.register` 重名会抛错。
- **DSH 还是 rc**：0.3.0-rc.4 接口可能变；升级后重新读包 README / 用 `cordis_inspect` 确认。
- **复用的 `createMcpToolDefinition` 来自 `@deepseek-ai/dsh-mcp-client` 的根导出**（不是内部路径）；若未来该导出变化要跟。
- **TypeScript 类型来源**：DSH 安装内的包不带 `.d.ts`（确认过）；类型从 npm 上的同版本 `@deepseek-ai/*` 包拿（它们带 `.d.ts`），或者依赖本地路径。
- **安全**：工具描述、工具结果都是服务器提供的不可信内容；不要记录凭据；stdio 环境要清洗。
- **许可**：内置包 MIT；照抄实现细节时保留许可与版权说明；图标要自己画。

---

## 11. 参考资料

- MCP 2026-07-28 变更总览：https://modelcontextprotocol.io/specification/2026-07-28/changelog
- MCP 2026-07-28 发布博客：https://blog.modelcontextprotocol.io/posts/2026-07-28/
- 本机 `dsh-mcp-client` README.zh.md / `src/connection.ts` / `src/tools.ts`
- `dsh-mcp-resources` README.zh.md（`mcpResources.register` 接口）
- `dsh-commands` README.zh.md（`CommandDefinition` / `CommandInvocation`）
- `dsh-user-questions` README.zh.md（`AskUserQuestionRequest`）
- `dsh-agent` README.zh.md（`agent.followup`）
- DSH `dsh-doc` 技能：`references/plugin-development.md`、`host-plugin.md`、`practices.md`、`configuration.md`
- 上一版调研：本文件 v1（2026-12-22 早上）——已按本稿的决定修订。

---

## 附录 A：后续能力映射要点（做之前再看）

### Prompts（v0.3）

- `client.listPrompts()` / `client.getPrompt({ name, arguments })` 拿 `messages`、`description`。
- **不要注册成模型工具**——prompt 是用户选择/触发的上下文模板。
- 入口：`/mcp-prompt` slash command（`ctx.commands.register` 的 handler 有 `{ agent, rawInput, signal }`；命令输出本身不进模型上下文）。
- 让 prompt 进入模型上下文：`agent.followup({ content: [...], source: {...} })`（`@deepseek-ai/dsh-llm` 的 `createUserMessage` 构造）。
- 服务器返回的 prompt 文本是不可信内容：保留来源标识，不当成 system prompt。
- 首版可以只做 `/mcp-prompt <server> <name> [JSON arguments]`，输出拼好的 prompt。

### MRTR / Elicitation（v0.4）

- 2026-07-28：结果可能是 `resultType: 'input_required'`，带 `inputRequests`；收集用户输入后带 `inputResponses` **重试原请求**。
- SDK 2.2.0 有 inputRequired 驱动和 handler；先读它的类型和文档，不要手写 JSON-RPC。
- DSH 侧映射：`ctx.userQuestions.ask({ questions: [...] })`（返回 `{ answers: [...] }`）。
- legacy 的 `elicitation/create` 也要按协商到的协议处理；**只在真正实现了才声明 client capability**。
- 限制重试轮数、超时、取消；用户拒绝就失败；不能自动批准。

### Subscriptions（v0.5）

- modern：`client.listen(filter)` 长连接 stream；连接断开/重连后重建订阅。
- legacy：`ClientOptions.listChanged` / `resources/subscribe` 分支；按 `getProtocolEra()` 区分。
- 变化到达后重新拉取列表、**原子替换**已注册工具；不要把每条通知塞进模型上下文。

### Tasks（v0.6）

- 官方扩展 `io.modelcontextprotocol/tasks`（不是核心）：`tasks/get` 轮询、取消、输入；v0.6.1 加 taskId 持久化/重启恢复和 `notifications/tasks` taskIds 订阅；v0.6.2 补 2026 任意请求 task 结果、2025 tasks/list、related-task metadata、input key 持久去重。**0.12.0 按 2026-07-28 Tasks 扩展规范收紧：只有 `tools/call` 支持 `CreateTaskResult`。**
- 先写 ADR：见 `docs/adr/0001-tasks-extension.md`。结论是 v0.6.0 先 inline polling；不把 task 映射成 DSH job，避免两套生命周期。
- SDK 2.2.0 没有 2026 Tasks 扩展示例运行时；升级到 2.6.0，使用 `@modelcontextprotocol/client/ext/tasks`。

### 明确不做

- Roots、Sampling（2026-07-28 已弃用）
- MCP Apps（独立大工程）
- 自动批准 elicitation

### 完整能力对照（review 用）

| 能力 | 内置 `dsh-mcp-client` | 我们（独立实现） |
|---|---|---|
| stdio / Streamable HTTP / 协议协商 | ✅ SDK 2.2.0 | v0.1 起自己做 |
| tools list/call/listChanged | ✅ | v0.1 起（listChanged 后续） |
| resources | ✅ `dsh-mcp-resources` | v0.2 用同一个 `ctx.mcpResources.register` |
| prompts | ❌ | v0.3 |
| MRTR / elicitation | ❌（capabilities: {}） | v0.4 |
| `subscriptions/listen` | ❌（仅 tools listChanged） | v0.5 |
| Tasks 扩展 | ❌（`MCP_UNSUPPORTED_TASK_EXECUTION`） | v0.6 |
| OAuth / 凭据模板 | ✅ | 后续，先不做 |
| MCP Apps | ❌ | 不做 |

---

---

## 附录 B：transport 是什么

**transport = 客户端和 MCP server 之间「怎么传消息」的通道。** MCP 规定了同一套 JSON-RPC 消息（谁发什么、字段长什么样），transport 只负责把消息送过去、把回应送回来。同一台 server 可以换 transport 而协议不变。

当前 MCP 规范定义两种（2026-07-28 仍然只有这两种；旧版的 HTTP+SSE 已被 Streamable HTTP 取代）：

### 1. `stdio` —— 把 server 当子进程跑

- 客户端 `spawn` 一个本地命令（`command`、`args`、`cwd`、`env`）
- 客户端 → server 的请求写进子进程的 **stdin**；server 的响应从 **stdout** 读回
- **stderr** 是 server 的日志（不参与协议）
- 适合：本地工具、文件系统类 server、npx 装的 server（如 `npx -y @modelcontextprotocol/server-github`）
- 生命周期：server 进程随连接生成；连接关闭要把它杀掉
- DSH 的注意点：子进程环境要清洗（`scrubbedParentEnv()`），不能把整个 `process.env` 传下去
- SDK：`import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'`

```js
new StdioClientTransport({
  command: 'node',
  args: ['/abs/path/server.js'],
  env: { ...scrubbedParentEnv(), ...userEnv },
  cwd: userCwd,
})
```

### 2. `streamable-http` —— 连一个远程 HTTP 端点

- 客户端向一个 URL（如 `https://example.com/mcp`）用 HTTP **POST** 发请求，响应可能直接是 JSON，也可能是一条 SSE 流
- 带请求头（`headers`，比如 `Authorization: Bearer ...`）
- 没有子进程；server 是已经在别处跑着的服务
- 适合：云端/团队共享的 MCP server、有 OAuth 的托管服务
- SDK：`new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })`

```js
new StreamableHTTPClientTransport(new URL('https://example.com/mcp'), {
  requestInit: { headers: { Authorization: 'Bearer ...' } },
})
```

### 什么时候选哪个

| 问题 | 结论 |
|---|---|
| server 是本地命令行程序？ | `stdio` |
| server 是远程 URL？ | `streamable-http` |
| 要不要在用户机器上跑进程？ | 要 → stdio；不想 → streamable-http |
| 配置里写什么字段？ | stdio: `command`/`args`/`env`/`cwd`；HTTP: `url`/`headers` |

**transport 和「协议版本」是两回事**：用 `stdio` 还是 `streamable-http` 不决定协商到 `2026-07-28` 还是 `2025-11-25`。协议版本由 SDK 的 `versionNegotiation: { mode: 'auto' }` 协商决定，两种 transport 都适用。

我们插件的 `config.servers.<name>.transport` 字段就是让用户在这里二选一；**v0.1 两条都要实现、都要测**（不是先做一条再做另一条）。
