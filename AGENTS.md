# AGENTS.md

## 版本与 GitHub 发布约定

本仓库是一个 npm workspace。两个包共用一条 release train 版本；详细流程见 [docs/releasing.md](./docs/releasing.md)。

- 一轮包改动或功能改动开始前，用 `node scripts/release-version.mjs set <version>` 设定下一个共享版本（例如 `0.12.0` / `0.12.0-beta.1`），不要只改一个 package 的版本号。
- 正常版本号/预发布 tag 由 GitHub Actions 的 `publish.yml` 发布：稳定版走 `latest`，beta 走 `beta`，日常构建走 `dev`。不要在本地直接 `npm publish`。
- 发布前必须通过 `npm run typecheck`、`npm test` 和 `npm run accept:core`；版本改动必须同时更新两个 package、lockfile、`src/version.ts` 和 DSH 对 core 的精确依赖（统一使用版本脚本）。
- Stable / beta 用 annotated tag `vX.Y.Z` / `vX.Y.Z-beta.N`，tag 必须等于两个 package 的当前版本；dev 由 workflow 临时生成，不创建 Git tag。
- 稳定版发布后，先把 `main` 的共享版本推进到下一个稳定目标。已经 tag 的版本不得移动或复用；修旧版必须发新版本。
