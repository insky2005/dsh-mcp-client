# @insky2005/mcp-client-core

与宿主无关、可直接启动的 MCP 客户端核心。它不依赖 DSH、Cordis 或任何 agent 框架，可以被普通 Node 进程或另一个 Agent 宿主直接使用。

## 边界

Core 负责 MCP 协议与客户端运行时：transport、协议协商、请求期限与取消、自动重连、tools/resources/prompts、elicitation 协议、两代 MCP Tasks、OAuth 协议和凭据使用策略。

它不负责 DSH 的命令、管理页、`mcp__...` 工具名、配置编辑器、用户问题 UI、WebServer callback 或凭据保存。这些由宿主适配层提供。DSH 的适配层在 [`@insky2005/dsh-mcp-client`](../dsh-mcp-client/README.md)。

## 直接运行

```js
import { createMcpClient } from '@insky2005/mcp-client-core'

const client = createMcpClient({
  servers: {
    demo: {
      transport: 'stdio',
      command: process.execPath,
      args: ['/absolute/path/to/mcp-server.js'],
      env: {},
      reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30000, maxAttempts: 10 },
      toolCallTimeoutMs: 60000,
      elicitationTimeoutMs: 300000,
      elicitationQuestionTimeoutMs: 60000,
    },
  },
})

await client.start()
console.log(client.listTools('demo'))
const result = await client.callTool('demo', 'echo', { text: 'hello' })
await client.stop()
```

`start()` 会创建各 server session 并开始连接；`stop()` 会释放连接、子进程和定时器。运行时不包含 LLM、对话或 agent loop，工具展示与注册由宿主决定。

## 核心 API

- `createMcpClient(options)` / `McpClient`：多 server runtime，自有 `start()` / `stop()`，事件订阅、列出工具、调用工具、资源与 prompt 操作。
- `McpSession`：一个 server 的连接与协议能力，可单独嵌入。
- `McpSessionOptions`：elicitation 回调、`resolveConfig`（每次连接重新解析配置）、task store、OAuth 交互与观察者。
- `McpServerConfig`、`DEFAULT_*`、`ConnectionState`：宿主配置与连接状态模型。
- `TaskRecordStore` / `MemoryTaskRecordStore`：持久化契约与内存默认实现。
- `McpOAuth`、`OAuthCallbackBroker` 接口和结构化 OAuth record：流程属于 Core，存储与回调传输属于宿主。
- `SecretRedactor`、`openExternalUrl` 等通用工具。

宿主可以根据自身能力实现可选端口。基础连接和工具调用不需要 DSH 的服务；没有 elicitation 处理器、持久化存储或 UI 时，对应能力不启用，但基础 tools 仍可工作。

## 配置与凭据

`McpServerConfig` 是 Core 自有的规范化客户端配置，不是 DSH 配置 schema。DSH 的 `Config`、`${credential:...}` 模板和 credentials record 映射留在 DSH 适配层。Core 的 OAuth 记录包含 token、refresh token、授权服务器元数据等协议所需状态，但实际保存方式由 `OAuthCredentialStore` 实现决定。

## 开发

在仓库根目录执行 `npm install`、`npm run build` 和 `npm test`。Core 包不依赖任何 `@deepseek-ai/*` 包；架构测试会检查这一点，也会检查通过包自身入口可加载核心 API。
