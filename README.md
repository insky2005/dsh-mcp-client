# dsh-mcp-client workspace

这个仓库包含两个可独立发布的包：

- [`@insky2005/mcp-client-core`](packages/mcp-client-core)：与宿主无关、可脱离 DSH 自运行的 MCP 客户端核心。
- [`@insky2005/dsh-mcp-client`](packages/dsh-mcp-client)：DSH 插件适配层，依赖 core，把 MCP 连接投影成 DSH tools、resources、prompts、命令和管理页。

依赖方向只有 `dsh-mcp-client → mcp-client-core`。Core 不依赖任何 `@deepseek-ai/*` 包，也不依赖 DSH 的配置、凭据、存储或 UI 服务。

## 开发

```sh
npm install
npm run build
npm run typecheck
npm test
```

架构与迁移约束见 [重构方案](docs/design/mcp-client-core-adapter-refactor.md)，DSH 插件安装与配置见 [插件 README](packages/dsh-mcp-client/README.md)。
