# GitHub Actions 发布流程

`@insky2005/mcp-client-core` 和 `@insky2005/dsh-mcp-client` 共用一条 release train 版本。DSH 包精确依赖同版本 core。版本以 `main` 上已经准备好的下一个稳定目标为基准，**beta/稳定版的具体版本由 Git tag 决定，不再为每次切换 beta 版本改文件**。

例如 `main` 当前版本是 `0.12.0`：

- 推 `v0.12.0-beta.1` → workflow 在本次 runner 中写入 `0.12.0-beta.1` 并发布到 npm `beta`；仓库版本仍保持 `0.12.0`。
- 推 `v0.12.0` → 发布到 npm `latest`，并在 GitHub 创建正式 Release。
- beta 与稳定版可以指向同一个 commit，不需要提交“改成 beta”再“改回稳定版”的版本提交。

## 发布通道

| 通道 | 版本形式 | npm dist-tag | Git / GitHub |
|---|---|---|---|
| 稳定版 | `x.y.z` | `latest` | annotated tag `vx.y.z`，普通 GitHub Release |
| Beta | `x.y.z-beta.N` | `beta` | annotated tag `vx.y.z-beta.N`，GitHub prerelease |
| 日常开发 | `x.y.z-dev.YYYYMMDD.<run>.<attempt>` | `dev` | 不创建 tag 或 GitHub Release |

- `latest` 只允许稳定版更新。beta 和 dev 必须显式发布到 `beta` / `dev`。
- Beta 的 `N` 从 1 递增；已发布的版本不能重发。同一 target 可以继续发 `beta.2`、`beta.3`。
- 两个包先发布 core，再发布 DSH adapter。tag 重跑时，npm 上已经存在的精确版本会被跳过，可以继续补发 DSH 包。
- 稳定版发布完成后，用版本脚本把 `main` 推进到下一个稳定目标（例如 `0.13.0`）一次。之后 beta/稳定版 tag 都从新的 target 派生；`main` 不再在 beta 和稳定版之间来回切换。

## Workflow 文件

- `.github/workflows/ci.yml`：PR 与 `main` push 运行，依次 `npm ci`、版本一致性检查、typecheck、全量测试、core-only 安装验收。
- `.github/workflows/publish.yml`：
  - push `v*` tag：验证 tag 的基础版本与 `main` target 一致；在 runner 中写入本次 tag 的精确版本，测试后发布 `latest` 或 `beta`，并创建 GitHub Release / prerelease。
  - 每天 UTC 00:00（北京时间 08:00）及手动 `workflow_dispatch`：发布 `dev` 快照。手动入口是 GitHub Actions 的 **Publish npm packages → Run workflow**。
  - `concurrency` 全局排队，避免两个发布同时写 npm dist-tag。
  - 使用 npm Trusted Publishing（GitHub OIDC），不需要在仓库中保存 `NPM_TOKEN`；工作流不设置 `registry-url` / `NODE_AUTH_TOKEN`，否则可能覆盖 OIDC 路径。

## 版本与 tag

`scripts/release-version.mjs` 管理两个 package、lockfile、`src/version.ts` 与 DSH 对 core 的精确依赖：

```sh
# 查看版本一致性
node scripts/release-version.mjs check

# 把 main 推进到下一个稳定目标（例如稳定版 0.12.0 发布之后）
node scripts/release-version.mjs set 0.13.0

# 验证待推的 tag；beta tag 会输出 beta，稳定版 tag 输出 latest
node scripts/release-version.mjs verify-tag v0.12.0-beta.1
```

`verify-tag` 的规则：tag 去掉 `v` 后的基础版本必须等于 `main` 的共享 target（`0.12.0-beta.1` 的 base 是 `0.12.0`）；在 runner 内，workflow 随后会把精确的 `0.12.0-beta.1` 写进本次检出的所有版本位置并构建。不要把 beta 版本号提交到 `main`。

不要直接手改某一个 package 的版本号；`src/version.ts` 也由脚本同步，避免 DSH 客户端上报版本和 npm 包不一致。

## Beta 发布步骤

1. `main` 的共享目标版本已经是 `0.12.0`；如果没有，先 `set` 并提交该 target。
2. 按需更新 CHANGELOG / 文档并提交内容。
3. 在当前 commit 上创建带 beta 后缀的 annotated tag，然后推送：

   ```sh
   git tag -a v0.12.0-beta.1 -m "v0.12.0-beta.1"
   git push origin v0.12.0-beta.1
   ```

4. workflow 校验 base → 在 runner 写入 `0.12.0-beta.1` → 测试 → 发布 core → 发布 DSH → 创建 GitHub prerelease。
5. 继续迭代 beta 时只换 tag：`v0.12.0-beta.2`。无需改 package.json，也不需要新的版本提交。

## 稳定版发布步骤

1. 确认 `main` 仍是 `0.12.0` target，CHANGELOG 可以定稿。
2. 在发布 commit 上创建 `v0.12.0` tag 并 push：

   ```sh
   git tag -a v0.12.0 -m "v0.12.0"
   git push origin v0.12.0
   ```

3. workflow 跑完整校验并发布 npm `latest`，然后创建 GitHub Release。
4. 稳定版发布成功后，立即把 main 的 target 推进到下一个版本（例如 `0.13.0`），单独提交：

   ```sh
   node scripts/release-version.mjs set 0.13.0
   git add -A && git commit -m "chore: start 0.13.0 development"
   git push origin main
   ```

Beta 和稳定版可以指向同一个 commit；稳定版 tag 不要移动。tag 的 base 与目标版本不一致时，`verify-tag` 会在发布前失败。

## 日常开发快照

- 日常快照从 `main` 的稳定 target 派生，例如 `0.12.0-dev.20261225.1.1`。base 由日期、GitHub run number 和 run attempt 组成，重跑不会撞版本。
- 在 Actions 手动运行 **Publish npm packages** 或等待每日定时任务；workflow 在 runner 内生成版本并发布到 `dev`，不写回 Git，不创建 tag / GitHub Release。
- 安装快照：`npm install @insky2005/dsh-mcp-client@dev`；DSH 内使用 `dsh plugin ... add @insky2005/dsh-mcp-client@dev`。
- 如果 `main` 已被改成 `0.12.0-beta.1` 之类的预发布版本，`prepare-dev` 会拒绝；正常流程中 target 保持稳定版本即可。

## npm Trusted Publishing 配置

两个包在 npmjs.com 的 **Settings → Trusted publisher** 中分别添加 GitHub Actions：

- Organization or user：`insky2005`
- Repository：`dsh-mcp-client`
- Workflow filename：`publish.yml`
- Environment name：留空（workflow 没有设置 environment）

Allowed actions 必须勾选 **Allow npm publish**（只勾默认的 `npm stage publish` 不够）。当前 workflow 不调用 `npm dist-tag`，所以不需要单独的 dist-tag 权限。

Trusted Publishing 要求 GitHub 仓库公开、runner 为 GitHub-hosted，且 npm CLI 为 11.5.1+。Trusted Publishing 不允许同时设置带 token 的 `.npmrc` 或 `NODE_AUTH_TOKEN`。两个包都已经有了 npm 包记录，可直接配置 Trusted Publisher。

## 失败恢复与回滚

- Beta/稳定版：若 core 已发布而 DSH 失败，修好权限或网络后重新运行同一 tag 的 workflow；npm 上已存在的精确版本会被跳过，不会重复发布。
- Dev：重跑会生成新的 run attempt 版本，不覆盖旧快照。
- npm 版本不可删除或覆盖。稳定版出问题时，用 `npm dist-tag add @insky2005/dsh-mcp-client@<previous> latest`（core 同理）把 `latest` 移回上一稳定版，再发修复版本；不要 unpublish。
- 发布流程不会移动已存在的 Git tag。需回退代码时 revert 并推进新版本。

## 当前基准

- 已发布稳定版：core `0.12.0`、DSH `0.12.0`；`dev` 已发布过 `0.12.0-dev.20261228.4.1`。
- `main` 的下一共享 target：`0.13.0`，尚未打 `v0.13.0` 或 `v0.13.0-beta.N` tag。
- 本地 `npm pack`、本地 profile 的 `link:` 安装和 CI 的 dev 快照都不是正式稳定版。
