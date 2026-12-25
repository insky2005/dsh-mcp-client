# 本地开发：core 构建联动 与 本地安装 dsh-mcp-client

本文只讲两件事：

1. 本地改完 `@insky2005/mcp-client-core` 后，怎样让 `@insky2005/dsh-mcp-client` **直接**用上新 core；
2. 把 `@insky2005/dsh-mcp-client` 打成 tarball 后，怎样装进本机 DSH profile。

下面命令假定你在仓库根目录（npm workspace 根）：

```sh
export REPO="$HOME/c/work.ai/deepseek-harness/dsh-plugins-workspace/dsh-mcp-client"
cd "$REPO"
```

## 0. 速查

| 目的 | 命令 |
|---|---|
| 日常开发：改 core 后直接用 | `npm run build --workspace @insky2005/mcp-client-core`，然后重启 DSH |
| 用打包后的 core 验证 adapter | `npm pack --workspace @insky2005/mcp-client-core --pack-destination dist` → `npm install --workspace @insky2005/dsh-mcp-client --no-save ./dist/insky2005-mcp-client-core-0.12.0.tgz` |
| 打包两个包 | `npm run build` → 两条 `npm pack --workspace ... --pack-destination dist`（见 §3.2） |
| 本地安装 adapter tarball | 先给 profile 的 `pnpm-workspace.yaml` 加 `overrides`（§3.3），再 `dsh plugin --profile <name> add <绝对路径>/insky2005-dsh-mcp-client-0.12.0.tgz` |

## 1. 前提与环境

- 仓库是 npm workspace（根 `package.json` 的 `workspaces: ["packages/*"]`），两个包都在 `0.12.0`。
- Node 24（`.nvmrc` 写的是 `24`）：`source ~/.nvm/nvm.sh && nvm use`。
- 根目录先 `npm install` 一次；它会建立 workspace 链接。
- **版本现状**：npm 上 `@insky2005/dsh-mcp-client` 的 latest 是 `0.11.0`，`@insky2005/mcp-client-core` 的 latest 是 `0.1.0`；当前仓库的 `0.12.0` 还没有发布。所以本地装 tarball 时，core 的依赖解析要用后面的 `overrides`。
- 改版本号不要手改某一个 `package.json`：按 `AGENTS.md` 用 `node scripts/release-version.mjs set <version>`，它会同步两个包、lockfile、`src/version.ts` 和 adapter 对 core 的精确依赖。

## 2. 本地开发：build core 后，dsh-mcp-client 直接用

### 2.1 原理：npm workspace 的 symlink

`npm install` 后，根 `node_modules/@insky2005` 下是符号链接：

```text
dsh-mcp-client -> ../../packages/dsh-mcp-client
mcp-client-core -> ../../packages/mcp-client-core
```

adapter 的 `package.json` 写的是精确依赖 `"@insky2005/mcp-client-core": "0.12.0"`，正好由 workspace 里的本地包满足，所以 adapter 的 `import '@insky2005/mcp-client-core'` 会解析到 `packages/mcp-client-core/lib/index.js`（core 的 `main`/`types`/`exports` 都指向 `lib/`）。

所以：**改完 core 的 `src/*.ts` 后只要重新 build core，adapter 下一次加载就会用新的 `lib/`**，不需要 `npm pack`、不需要重新 `npm install`、也不需要重新 `dsh plugin add`。

### 2.2 日常最小循环

```sh
cd "$REPO"
npm run build --workspace @insky2005/mcp-client-core
```

如果 adapter 自身的源码也改了，或者 core 的导出签名变了，再 build 一次 adapter：

```sh
npm run build --workspace @insky2005/dsh-mcp-client
# 或者在根目录一次性按 core → adapter 顺序构建两个包：
npm run build
```

验证 adapter 现在解析到哪个 core（在 adapter 包目录里执行）：

```sh
cd "$REPO/packages/dsh-mcp-client"
node --input-type=module -e "console.log(import.meta.resolve('@insky2005/mcp-client-core'))"
# → file:///.../dsh-mcp-client/packages/mcp-client-core/lib/index.js
```

让正在跑的 DSH 用上新代码：DSH Desktop 的 `desktop` profile 如果是用 `link:` 装的 adapter（查看方法见 §3.1），**完全退出并重开 DSH**（或按你所用环境的 profile 重载方式）即可；HMR 只热更新配置，源码改动必须重启。

`npm run typecheck` 在根目录会先全量 build core 与 adapter；`npm test` 也一样。单独跑 adapter 的 `npm run typecheck --workspace @insky2005/dsh-mcp-client` 之前，要确认 core 已经 build 过（否则 `lib/*.d.ts` 可能是旧的）。

`npm run check:lib` 会在全量 build 后检查 `packages/*/lib` 是否有未提交的差异（`typecheck` / `test` 都会先 build，但不会阻止你忘记提交生成的 lib）。CI 会跑这一步。

### 2.3 如果确实要用「打包后的 core」去喂 dsh-mcp-client

只在要验证 tarball 内容（`files`、`exports`、依赖边界）时用；日常开发不要这么做。

```sh
cd "$REPO"
npm run build --workspace @insky2005/mcp-client-core
npm pack --workspace @insky2005/mcp-client-core --pack-destination dist
# → dist/insky2005-mcp-client-core-0.12.0.tgz

npm install --workspace @insky2005/dsh-mcp-client --no-save \
  ./dist/insky2005-mcp-client-core-0.12.0.tgz
```

`--no-save` 不会改 `package.json` / `package-lock.json`；它会把 tarball 解到 `packages/dsh-mcp-client/node_modules/@insky2005/mcp-client-core`。这个**嵌套副本**会遮蔽根目录的 workspace 符号链接，也就是 adapter 真的开始用 tarball 里的 core 了。确认：

```sh
cd "$REPO/packages/dsh-mcp-client"
node --input-type=module -e "console.log(import.meta.resolve('@insky2005/mcp-client-core'))"
# → file:///.../dsh-mcp-client/packages/dsh-mcp-client/node_modules/@insky2005/mcp-client-core/lib/index.js
```

恢复回源码直连（不需要重装全部依赖）：

```sh
rm -rf "$REPO/packages/dsh-mcp-client/node_modules/@insky2005/mcp-client-core"
```

如果不带 `--no-save`，npm 会把 adapter 的依赖改成 `file:../../dist/insky2005-mcp-client-core-0.12.0.tgz` 并改 lockfile——**不要提交这种改动**。恢复：

```sh
cd "$REPO"
git restore packages/dsh-mcp-client/package.json package-lock.json
rm -rf packages/dsh-mcp-client/node_modules/@insky2005/mcp-client-core
npm install
```

### 2.4 常见坑

- 只改 `src/` 不 build：adapter 读的是 `lib/`，看不到变化。
- 改了 `src/`、build 了但忘了提交生成的 `lib/`：`npm run check:lib` 会在 CI 失败，必须把生成的 `lib` 一起提交。
- TypeScript 编辑器里类型不更新：core 的 `.d.ts` 也在 `lib/`，重新 build core 才会生成。
- 跑过 §2.3 的 tarball 验证之后，别忘记删 `packages/dsh-mcp-client/node_modules/@insky2005/mcp-client-core`，否则后续 core build 不会生效（解析被嵌套副本挡住）。
- 在根目录做 `npm pack` 时要显式 `--pack-destination dist`：workspace 下 npm 会忽略包内 `.npmrc` 的 `pack-destination`（会警告 `ignoring workspace config`），不加参数会把 `.tgz` 放到仓库根目录。
- 如果你的 shell 提示 `npm ERR! ... EPERM`（`~/.npm` 缓存权限问题），临时换个可写缓存：`export npm_config_cache=/tmp/dsh-npm-cache`。

## 3. 打包 dsh-mcp-client 后，在本地安装

### 3.1 先看 profile 现在是哪种安装

```sh
node -e "const p=require(process.env.HOME+'/.dsh/profiles/desktop/package.json'); console.log(p.dependencies['@insky2005/dsh-mcp-client'])"
```

- 输出 `link:/.../packages/dsh-mcp-client` → 源码直连安装（本地开发态，§2 的 build 后重启即可）；
- 输出 `file:/...tgz` → tarball 安装（本节就是教这个）。

当前这台 Mac 的 `desktop` profile 是 `link:` 到本仓库的 `packages/dsh-mcp-client`。要换成 tarball，先按 §3.4 的 remove 再 add。

### 3.2 构建并打包

```sh
cd "$REPO"
npm run typecheck
npm test
npm run build

npm pack --workspace @insky2005/mcp-client-core --pack-destination dist
npm pack --workspace @insky2005/dsh-mcp-client --pack-destination dist
ls -l dist/insky2005-mcp-client-core-0.12.0.tgz dist/insky2005-dsh-mcp-client-0.12.0.tgz
tar -tzf dist/insky2005-dsh-mcp-client-0.12.0.tgz | head -20   # 应包含 lib/、cordis.patch.yml、locale/、client.js、icon.svg …
```

- 两个 tarball 都要：core 0.12.0 没在 npm 上，profile 里要靠它（§3.3）。
- adapter 的 `prepack` 会自动再跑一次 adapter 的 build；core 没有 `prepack`，所以打包前必须手动 build core（根目录 `npm run build` 已包含）。

### 3.3 关键一步：在 profile 里用 overrides 指向本地 core tarball

直接装 adapter tarball 会失败，因为 adapter 声明了精确依赖 `@insky2005/mcp-client-core@0.12.0`，而 npm registry 上没有这个版本：

```text
ERR_PNPM_NO_MATCHING_VERSION  No matching version found for @insky2005/mcp-client-core@0.12.0
The latest release of @insky2005/mcp-client-core is "0.1.0"
```

实测：把 core tarball 先单独 `add` 也没用；一条命令同时 `add` 两个 tarball 也没用，pnpm 仍会去 registry 找 `0.12.0`。**必须**在 profile 的 `pnpm-workspace.yaml` 里写 pnpm `overrides`。

1）如果 profile 还不存在，先初始化一下（会创建 `~/.dsh/profiles/<name>`，带 `@deepseek-ai/dsh-base`）：

```sh
dsh plugin --profile mcpdev list
```

2）编辑 `~/.dsh/profiles/mcpdev/pnpm-workspace.yaml`，在原有内容后面加上（**绝对路径**）：

```yaml
overrides:
  '@insky2005/mcp-client-core': 'file:/ABSOLUTE/PATH/dsh-mcp-client/dist/insky2005-mcp-client-core-0.12.0.tgz'
```

整个文件长这样：

```yaml
packages:
  - .

nodeLinker: hoisted
autoInstallPeers: false

overrides:
  '@insky2005/mcp-client-core': 'file:/ABSOLUTE/PATH/dsh-mcp-client/dist/insky2005-mcp-client-core-0.12.0.tgz'
```

3）安装 adapter tarball（路径也要绝对路径）：

```sh
dsh plugin --profile mcpdev add /ABSOLUTE/PATH/dsh-mcp-client/dist/insky2005-dsh-mcp-client-0.12.0.tgz
```

成功后会看到 `dependencies: + @insky2005/dsh-mcp-client 0.12.0`，profile 的 `package.json` 会变成：

```json
{
  "dependencies": { "@insky2005/dsh-mcp-client": "file:/.../insky2005-dsh-mcp-client-0.12.0.tgz" },
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@insky2005/dsh-mcp-client"] } }
}
```

（`dsh plugin add` 会自动把 `@insky2005/dsh-mcp-client` 追加进 `dsh.profile.bundles`；core 会以 override 的 tarball 装进 profile 的 `node_modules`，不会出现在 dependencies 里。）

4）验证：

```sh
cat ~/.dsh/profiles/mcpdev/package.json
ls ~/.dsh/profiles/mcpdev/node_modules/@insky2005/   # 应同时有 dsh-mcp-client、mcp-client-core
node -p "require(process.env.HOME+'/.dsh/profiles/mcpdev/node_modules/@insky2005/mcp-client-core/package.json').version"   # 0.12.0
dsh --profile mcpdev --dump-config | grep -n -A2 '@insky2005/dsh-mcp-client'
```

`--dump-config` 里应看到 `# == @insky2005/dsh-mcp-client` 这一层。之后启动 `dsh --profile mcpdev`（Desktop 用户重启 DSH），在会话里执行 `/mcp-connector status` 检查；`servers` 配置写在 `~/.dsh/profiles/<name>/cordis.patch.yml`，示例见 [插件 README §快速配置](../packages/dsh-mcp-client/README.md#快速配置)。

### 3.4 更新、卸载、切回源码直连

**改代码后重新 pack，再 add 同一个文件不生效**：pnpm 会显示 `Already up to date`，装的还是旧内容（实测）。要 `remove` 再 `add`：

```sh
dsh plugin --profile mcpdev remove @insky2005/dsh-mcp-client
dsh plugin --profile mcpdev add /ABSOLUTE/PATH/dsh-mcp-client/dist/insky2005-dsh-mcp-client-0.12.0.tgz
# 然后重启 DSH
```

（也可以发新版本、换文件名，但请走 `node scripts/release-version.mjs set <version>`，不要手改版本号。）

**腾出手来用源码直连开发**（推荐日常迭代，不用反复 pack）：

```sh
dsh plugin --profile mcpdev remove @insky2005/dsh-mcp-client
dsh plugin --profile mcpdev add link:/ABSOLUTE/PATH/dsh-mcp-client/packages/dsh-mcp-client
```

`link:` 时 adapter 仍从 checkout 自己的 `node_modules` 解析 core（workspace 符号链接），所以之后就是 §2 的循环：build core → 重启。pnpm 会打一条 peerDependencies 警告，DSH 宿主会解析这些 peer，属正常。

**卸载**：`dsh plugin --profile mcpdev remove @insky2005/dsh-mcp-client`，并把 `pnpm-workspace.yaml` 里的 `overrides` 两行删掉。override 留着会让以后安装 registry 上的 `@insky2005/mcp-client-core` 都被指向这个本地 tgz。

### 3.5 这台 Mac 上的 dsh CLI 入口（Desktop 没把 `dsh` 放进 PATH）

在 DSH 会话的 shell 里 `$DSH_NODE_EXECUTABLE` / `$DSH_INSTALL_DIR` 已存在；普通终端里可写死：

```sh
export DSH_NODE_EXECUTABLE="/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"
export DSH_INSTALL_DIR="/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh"
dsh_plugin() { ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" "$DSH_INSTALL_DIR/lib/bin.js" plugin "$@"; }
```

然后就能用 `dsh_plugin --profile mcpdev add ...`。`dsh plugin` 会把参数转发给 pnpm，因此 `pnpm` 必须在 PATH 上；这台机可用工作区里现成的 shim：

```sh
export PATH="/Users/loie/c/work.ai/deepseek-harness/dsh-plugins-workspace/.dsh-local-test/bin:$PATH"
```

如果想用 `dsh --profile ... --dump-config` 这类非 plugin 命令，同样写法但去掉末尾的 `plugin`（`... "$DSH_INSTALL_DIR/lib/bin.js" --profile mcpdev --dump-config`）。

**Desktop 的 `desktop` profile 是保留 profile**：要先用 Desktop 打开过一次让它初始化，改 profile 前完全退出 DSH，改完再重开。为了不弄坏日常 profile，建议先在 `mcpdev` 这样的测试 profile 上演练。

也可以在 GUI 里等价操作：**插件 → 添加插件 → 安装第三方插件**，填 tarball 的**绝对路径**（DSH 的安装 spec 对本地路径要求绝对路径，相对路径会被拒绝）。

## 4. 验收清单

- [ ] `npm run typecheck`、`npm test` 通过（可选但推荐）。
- [ ] `dist/insky2005-mcp-client-core-0.12.0.tgz`、`dist/insky2005-dsh-mcp-client-0.12.0.tgz` 都已生成。
- [ ] `~/.dsh/profiles/<name>/pnpm-workspace.yaml` 有 `overrides`，指向 core tarball 的绝对路径。
- [ ] `~/.dsh/profiles/<name>/package.json`：dependency 是 `file:...tgz`，`dsh.profile.bundles` 里有 `@insky2005/dsh-mcp-client`。
- [ ] `node_modules/@insky2005/mcp-client-core/package.json` 的 version 是 `0.12.0`（来自本地 tgz）。
- [ ] `dsh --profile <name> --dump-config` 里能看到 `# == @insky2005/dsh-mcp-client` 层。
- [ ] 启动 profile 后 `/mcp-connector status` 正常；配置了 `servers` 的 MCP server 能连上。

## 5. Makefile 快捷目标

仓库根目录带一个 `Makefile`，`make help` 列出全部目标。默认 `PROFILE=mcpdev`（避免改到日常用的 `desktop`），可用 `PROFILE=desktop` 覆盖。

| 目标 | 作用 |
|---|---|
| `make install-deps` | 根目录 `npm install` |
| `make build-core` | 只 build core（之后 adapter 直接用，§2.2） |
| `make build` | core → adapter 全量 build |
| `make typecheck` / `make test` / `make accept-core` | 对应根目录脚本；`make check` 三个都跑 |
| `make pack` | build + 两个 tgz → `dist/` |
| `make use-packed-core` | §2.3：把 dist 里的 core tgz 装进 adapter（`--no-save`） |
| `make use-workspace-core` | 删除嵌套 core 副本，恢复 workspace 符号链接 |
| `make resolve-core` | 打印 adapter 当前解析到的 core 路径 |
| `make profile-init` | 初始化 `~/.dsh/profiles/$(PROFILE)` |
| `make profile-status` | 看该 profile 的 adapter 依赖、bundles 和 override |
| `make install-local` | §3 全流程：pack → 写 core override → 重装 adapter tarball |
| `make link-local` | 把 profile 改成 `link:` 到本仓库 adapter 目录（源码直连） |
| `make remove-local` | 从 profile 移除 adapter |
| `make clean` | 删 `dist/` |

常用变量：

```sh
make install-local PROFILE=desktop
make install-local DSH_HOME=/tmp/dsh-home   # 用隔离的 DSH_HOME 演练
make install-local DSH='dsh'                # 手动指定 dsh 命令前缀
```

- 这台 Mac 没把 `dsh` 放 PATH：Makefile 会检测 `/Applications/DeepSeek Harness.app` 并自动使用 Desktop 内置 CLI（`ELECTRON_RUN_AS_NODE=1 ... lib/bin.js`）；检测到 `../.dsh-local-test/bin/pnpm` 时也会临时加进 `PATH`。自动探测不生效时用 `DSH='...'` 手动指定。
- Makefile 为子进程默认设置 `npm_config_cache=$(REPO)/.npm-cache`（仅 make，不污染 shell），避免 `~/.npm` 的 EPERM。
- `make install-local` / `link-local` 会先 `remove` 再 `add`，所以可以反复执行（更新本地包也用它）。改回源码直连：`make link-local PROFILE=...`。
- `make install-local` 会用 `scripts/set-profile-core-override.mjs` 把 `overrides['@insky2005/mcp-client-core']` 写成当前 core tgz 的绝对 `file:` 路径（幂等，保留 YAML 其余内容）。

## 6. 相关文档

- [插件 README · 安装与快速配置](../packages/dsh-mcp-client/README.md)
- [完整配置 / 协议参考](../packages/dsh-mcp-client/docs/reference.md)
- [发布流程](releasing.md)（改版本、tag、npm Trusted Publishing）
- [core/adapter 边界重构方案](design/mcp-client-core-adapter-refactor.md)
- [MCP 规范符合性评审（2026-07-28）](MCP-CONFORMANCE-REVIEW-2026-07-28.md)

