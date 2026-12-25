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

### 本地开发与本地安装

仓库根目录有 `Makefile`（`make help` 查看全部目标），常用的：

```sh
make build-core                    # 改完 core 后重新构建；workspace 符号链接让 dsh-mcp-client 直接用上
make pack                          # 构建并打包两个 tgz 到 dist/
make install-local PROFILE=mcpdev  # 把 adapter tarball 装进测试 profile
make link-local PROFILE=mcpdev     # profile 改回 link: 指向本仓库 adapter（源码直连）
make use-packed-core               # 临时把打包后的 core 装进 adapter（--no-save）
make use-workspace-core            # 删掉 core 副本，恢复 workspace 链接
make check                         # typecheck + test + accept-core
```

说明：

- 根目录是 npm workspace，`@insky2005/mcp-client-core` 通过 `node_modules` 符号链接指向 `packages/mcp-client-core`。改完 core 执行 `npm run build --workspace @insky2005/mcp-client-core` 即可被 `dsh-mcp-client` 直接使用，不需要 `npm pack`。
- 本地安装 `@insky2005/dsh-mcp-client@0.12.0` 的 tarball 时，它精确依赖的 `@insky2005/mcp-client-core@0.12.0` 还没发布到 npm，需要先在 profile 的 `pnpm-workspace.yaml` 里用 `overrides` 指向本地 core tgz；`make install-local` 会自动写入。
- `make install-local` 默认 `PROFILE=mcpdev`，不会动日常的 `desktop`；要装到 `desktop` 请显式传 `PROFILE=desktop`。
- 原理、验证方法、回滚与常见报错见 [本地开发与本地安装](docs/local-development.md)。

架构与迁移约束见 [重构方案](docs/design/mcp-client-core-adapter-refactor.md)，DSH 插件安装与配置见 [插件 README](packages/dsh-mcp-client/README.md)。

## 发布

GitHub Actions 负责 CI 和 npm 发布。稳定版使用 `latest`，beta 使用 `beta`，每日/手动开发快照使用 `dev`；两个包使用同一 release train 版本。完整规则、Trusted Publishing 配置和失败恢复见 [发布流程](docs/releasing.md)。
