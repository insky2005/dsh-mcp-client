# @insky2005/dsh-mcp-client

DSH 的 MCP 连接器插件。它通过官方 `@modelcontextprotocol/client` SDK 连接外部 MCP 服务器，把 MCP tools、resources 和 prompts 接入 DSH，并支持 elicitation、list 变更订阅、MCP Tasks、自动重连、凭据模板和 Streamable HTTP OAuth。

支持 `stdio` 与 `streamable-http`，协议覆盖 MCP `2025-11-25` 和 `2026-07-28`。

本包是 DSH 宿主适配层；MCP 协议与客户端运行时在独立的 [`@insky2005/mcp-client-core`](../mcp-client-core/README.md)。Core 不依赖 DSH，可以由其他 Agent 宿主或普通 Node 进程直接启动。

## 安装

从 npm 仓库安装（推荐）：

```sh
dsh plugin --profile desktop add @insky2005/dsh-mcp-client
```

需要固定版本时可以写 `@insky2005/dsh-mcp-client@0.12.0`。安装后输入 `/mcp-connector status` 查看连接状态。

也可以在 DSH 的 **插件 → 添加插件 → 安装第三方插件** 中输入包名 `@insky2005/dsh-mcp-client`。npm 包页面是 [npmjs.com/package/@insky2005/dsh-mcp-client](https://www.npmjs.com/package/@insky2005/dsh-mcp-client)，源码在 [github.com/insky2005/dsh-mcp-client](https://github.com/insky2005/dsh-mcp-client)。开发时如需从本地 tarball 安装，见[本地开发与本地安装](../../docs/local-development.md)。

## 快速配置

插件通过一行空配置安装，在 profile 的用户 patch 中填写 `servers`：

```yaml
- id: insky2005-dsh-mcp-client
  name: '@insky2005/dsh-mcp-client'
  config:
    servers:
      demo:
        transport: stdio
        command: node
        args: ['/absolute/path/to/mcp-server.js']
      remote:
        transport: streamable-http
        url: 'https://mcp.example.com/mcp'
        headers:
          Authorization: 'Bearer ${credential:API_TOKEN}'
```

`serverName`（`servers` 的键）只能包含字母、数字、`_`、`-`，最长 32 个字符。

常用可选项：

```yaml
        enabled: true              # 设为 false 可暂时停用，不用删除配置
        disabledTools: ['slow']    # 按原始 tool 名停用这个 server 的个别 tool
        reconnect:
          enabled: true
          initialDelayMs: 500
          maxDelayMs: 30000
          maxAttempts: 10
        toolCallTimeoutMs: 60000
        elicitationTimeoutMs: 300000
        elicitationQuestionTimeoutMs: 60000
        oauth:                     # 仅 streamable-http
          scope: 'mcp:read'
```

凭据模板可用于 stdio 的 `command` / `args` / `env` / `cwd`，以及 HTTP 的 `url` / `headers`。凭据值通过 DSH credentials 解析，不会写回配置或状态文本。缺少凭据时 server 会显示明确错误，补齐凭据后自动重连。

OAuth 的完整配置字段和行为（含 2026-07-28 的 Client ID Metadata Documents 和 `clientRegistration` 选择）见 [详细参考](docs/reference.md)。

## 可视化配置

点侧边栏的 **MCP Connector** 可以直接打开管理页（与 **插件** 页里的 **MCP Connector** 配置页相同）：查看每个 server 的连接状态、展开查看 tools，执行重连、OAuth 授权或退出授权，并添加、编辑或删除 MCP servers；也可配置 stdio / Streamable HTTP、OAuth、超时和自动重连等选项。每个 server 有启用/停用开关，每个 tool 可单独启用/停用；tool 详情还能展开查看 input schema、调用超时和 task 支持信息，并可复制 tool 名。也可以查看 server 的 resources 和 resource templates 清单（URI、名称、描述、mimeType），以及 prompts 模板的名称、描述和参数。也可以导入或导出 JSON / YAML 配置。保存后插件会按新配置重新加载连接，状态页会自动刷新。

## 配置导入 / 导出

管理页顶部提供 **导入配置** 和 **导出配置**。导出格式采用常见的 `.mcp.json` 形状（`mcpServers` 映射，Claude Code 等客户端使用同一约定；MCP 协议本身没有正式规定配置文件格式）。JSON 导出为 `mcp.json`，YAML 导出为 `mcp.yaml`：

```json
{
  "mcpServers": {
    "demo": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/server.js"],
      "env": {},
      "x-dsh": { "enabled": true, "disabledTools": [], "toolCallTimeoutMs": 60000 }
    },
    "remote": { "type": "http", "url": "https://mcp.example.com/mcp", "headers": {} }
  }
}
```

DSH 专有设置（`enabled`、`disabledTools`、`reconnect`、超时和 `oauth`）放在 `x-dsh` 中，其他客户端可忽略；再次导入本插件时会完整还原。导入也接受 `mcpServers` 的 Claude Code 形状和 VS Code 的 `servers` 形状，JSON / YAML 可自动识别；`type: http`、`streamable-http` 和没有 `type` 但带 `url`/`command` 的条目会转换为对应的 transport。导入方式可选“合并（同名覆盖，保留其他 server）”或“替换全部 servers”。未知字段会列为提示，SSE 等不支持的 transport 会被拒绝本次导入。导出不会解析 `${credential:NAME}`，但配置里直接写明的值会原样出现在导出文件中，备份请妥善保管。

## 快速用法

工具会自动注册为 `mcp__<serverName>__<rawName>`；resources 通过 DSH 的 `mcpResources` 提供，prompts 用命令加载。

所有管理操作统一通过 `/mcp-connector <subcommand>` 使用；不带参数或 `/mcp-connector help` 会列出子命令。

| 子命令 | 用途 |
|---|---|
| `status [serverName]` | 查看各 server 状态；带 serverName 时列出该 server 的 tool 清单 |
| `prompt <server> [prompt] [JSON]` | 加载 MCP prompt；只写 server 可列出 prompts |
| `auth <serverName>` | 强制重新走一遍 OAuth 浏览器授权 |
| `logout <serverName>` | 清除已保存的 OAuth 凭据并回到 `authorizing`（不打开浏览器） |
| `reconnect <serverName>` | 立即被动重连；复用或刷新已有 token，不主动打开浏览器 |
| `tasks [taskId 或 serverName 片段]` | 查看持久化的 MCP task 记录和最终结果 |
| `task-list [serverName]` | 查询支持 `tasks/list` 的 legacy server 任务列表 |

`logout` 会清除该 OAuth server 在本机保存的 token、refresh token、动态客户端注册和 discovery 状态，并回到需要重新授权的 `authorizing` 状态；之后用 `auth` 或管理页的“授权”即可重新登录。

连接失败会按 `reconnect` 策略退避重试，初次连接失败也相同。重试耗尽后可用 `/mcp-connector reconnect <serverName>` 手动重试。URL elicitation 会在 `userQuestions` 中询问是否打开链接，并在等待服务器确认时提供重新打开或取消工具调用的选项。

当前不支持：`toolLoading: on-demand`、按 URI 的 `resources/subscribe`。

## 文档

- [CHANGELOG.md](./CHANGELOG.md)：版本历史与发布说明
- [docs/reference.md](./docs/reference.md)：完整配置、协议行为、状态说明与开发参考
