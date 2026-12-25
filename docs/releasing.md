# GitHub Actions 发布流程

`@insky2005/mcp-client-core` 和 `@insky2005/dsh-mcp-client` 共用一条 release train 版本。DSH 包精确依赖同版本 core（例如 `0.12.0`）。从 `0.12.0` 起，两个包的 `package.json`、lockfile、`src/version.ts` 和依赖版本必须一致。

## 发布通道

| 通道 | 版本形式 | npm dist-tag | Git / GitHub |
|---|---|---|---|
| 稳定版 | `x.y.z` | `latest` | annotated tag `vx.y.z`，普通 GitHub Release |
| Beta | `x.y.z-beta.N` | `beta` | annotated tag `vx.y.z-beta.N`，GitHub prerelease |
| 日常开发 | `x.y.z-dev.YYYYMMDD.<run>.<attempt>` | `dev` | 不创建 tag 或 GitHub Release |

- `latest` 只允许稳定版更新。beta 和 dev 发布必须显式使用 `--tag beta` / `--tag dev`。
- Beta 的 `N` 从 1 递增，已经发布过的版本不能重发；同一基础版本可以继续发 `beta.2`、`beta.3`。
- 日常版本在 CI 的一次运行中由 `scripts/release-version.mjs prepare-dev` 临时生成，不写回 Git；版本里包含日期、run number 和 attempt，重跑也不会撞版本。
- 两个包先发布 core，再发布 DSH adapter。tag 重跑时，已经存在于 npm 的精确版本会被跳过，因此可以继续补发 DSH 包。

## Workflow 文件

- `.github/workflows/ci.yml`：所有 PR 与 `main` push 运行，依次 `npm ci`、typecheck、全量测试、core-only 安装验收。
- `.github/workflows/publish.yml`：
  - push `v*` tag：校验 tag/package/version/dependency 一致性，测试后发布稳定版或 beta，并创建 GitHub Release / prerelease。
  - 每天 UTC 00:00（北京时间 08:00）及手动 `workflow_dispatch`：发布 `dev` 快照。手动入口位于 GitHub Actions 的 **Publish npm packages → Run workflow**。
  - `concurrency` 全局排队，避免两个发布同时写 npm dist-tag。
  - 发布使用 npm Trusted Publishing（GitHub OIDC），不需要在仓库里保存 `NPM_TOKEN`；工作流不设置 `registry-url`/`NODE_AUTH_TOKEN`，否则可能覆盖 OIDC 路径。

## 发布前的校验

`scripts/release-version.mjs` 是唯一修改版本号的入口：

```sh
# 查看一致性（会检查两个 package.json、lockfile、src/version.ts 与内部依赖）
node scripts/release-version.mjs check

# 为下一个稳定目标/预发布准备版本：两个 package 和 core 依赖同步修改
node scripts/release-version.mjs set 0.12.0-beta.1

# 只允许 GitHub 标签工作流调用；稳定版输出 latest，beta 输出 beta
node scripts/release-version.mjs verify-tag v0.12.0-beta.1
```

不要直接改某一个 package 的版本号；`src/version.ts` 也由脚本更新，避免 DSH 客户端上报的版本与 npm 包不一致。

## 稳定版 / Beta 发布步骤

1. 从 `main` 准备发布内容，更新对应包的 CHANGELOG（保留“开发中”，待稳定版发布后改成实际日期）。
2. 用脚本写入版本，例如 `node scripts/release-version.mjs set 0.12.0-beta.1`。
3. 本地运行 `npm run typecheck`、`npm test`、`npm run accept:core`；检查 `git diff`。
4. 提交版本和文档改动，在发布 commit 上创建 annotated tag，并推送 tag：

   ```sh
   git tag -a v0.12.0-beta.1 -m "v0.12.0-beta.1"
   git push origin main --follow-tags
   ```

5. GitHub Actions 的 **Publish npm packages** 会重新跑完整校验，然后按 tag 自动选择 `latest` 或 `beta`。稳定版发布完成后，立即把 main 推进到下一个稳定目标版本（例如 `0.13.0`），避免后续 dev 快照仍基于已发布版本。

注意：`git tag` 必须与两个 `package.json` 的版本完全一致（去掉前缀 `v`）；workflow 在发布前会用 `verify-tag` 拒绝不一致的 tag。

## 日常开发快照

- 当前 `main` 的共享版本必须是稳定的下一目标（例如 `0.12.0`），不能带 `-beta.N` 或 `-dev...`，否则 `prepare-dev` 会拒绝。
- 在 Actions 手动运行 **Publish npm packages** 或等待每日定时任务，workflow 会在 runner 内生成 `0.12.0-dev.<UTC 日期>.<run>.<attempt>`，写入两个 package 及 DSH 的 core 依赖，完成测试后发布到 `dev`。
- 安装快照：`npm install @insky2005/dsh-mcp-client@dev`（DSH 内使用 `dsh plugin ... add @insky2005/dsh-mcp-client@dev`）。
- Dev 快照不是稳定 API，不创建 Git tag / GitHub Release，不代表当前 main 已可发布。

## npm Trusted Publishing 配置（首次启用）

在 npmjs.com 两个包的 **Settings → Trusted publisher** 中分别添加 GitHub Actions：

- Organization or user：`insky2005`
- Repository：`dsh-mcp-client`
- Workflow filename：`publish.yml`
- Environment name：留空（workflow 没有设置 environment）

要求 GitHub 仓库为公开仓库、runner 为 GitHub-hosted，且 npm CLI 为 11.5.1+（Node 24 自带的新版 npm 满足）。Trusted Publishing 不允许 `NODE_AUTH_TOKEN` 或带 token 的 `.npmrc` 与 OIDC 混用。

`@insky2005/mcp-client-core` 是尚未发布的包：如果 npm 设置页还不能为新包配置 trusted publisher，先由维护者使用 npm 账号的 2FA 做一次首次引导发布，发布后立即配置 trusted publisher，后续仍由 workflow 发布。不要把长期 NPM_TOKEN 提交到仓库或 workflow。

## 失败恢复与回滚

- 稳定版/beta：若 core 已发布而 DSH 发布失败，修好权限/网络后重跑同一 workflow；存在且版本完全相同的包会被跳过，不会重复发布。
- Dev：重跑会生成新的 attempt 版本，不会覆盖旧快照。
- npm 版本不可删除或覆盖。稳定版出问题时，用 `npm dist-tag add @insky2005/dsh-mcp-client@<previous> latest`（core 同理）把 `latest` 移回上一稳定版，再发修复版本；不要 unpublish。
- 发布流程不会修改已存在的 Git tag。需要回退代码时 revert 并推进新版本。

## 本地和发布流水线的边界

当前仓库里已有 `v0.11.0` 的比较旧 tag（包含重构前的本地发布点），本轮把下一目标设为 `0.12.0`。只有推送新的 `v0.12.0*` tag 才会触发 GitHub 发布；本地 `npm pack`、本地 profile 的 `link:` 安装和 CI 的 dev 快照都不是正式稳定版。
