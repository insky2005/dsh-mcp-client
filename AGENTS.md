# AGENTS.md

## 版本与 GitHub 发布约定

本仓库是一个 npm workspace。两个包共用一条 release train 版本；详细流程见 [docs/releasing.md](./docs/releasing.md)。

- 一轮包改动或功能改动开始前，用 `node scripts/release-version.mjs set <version>` 把 `main` 推进到下一个共享稳定目标（例如 `0.12.0`），不要只改一个 package 的版本号。Beta 的精确版本由 tag 派生，不需要为发 beta 改提交版本。
- 正常版本号/预发布 tag 由 GitHub Actions 的 `publish.yml` 发布：稳定版走 `latest`，beta 走 `beta`，日常构建走 `dev`。不要在本地直接 `npm publish`。
- 发布前必须通过 `npm run typecheck`、`npm test` 和 `npm run accept:core`；版本改动必须同时更新两个 package、lockfile、`src/version.ts` 和 DSH 对 core 的精确依赖（统一使用版本脚本）。
- Stable / beta 用 annotated tag `vX.Y.Z` / `vX.Y.Z-beta.N`。`main` 保持稳定 target（例如 `0.12.0`），tag 的基础版本必须等于这个 target；beta 的精确版本由 workflow 在 runner 中写入，不要为了发 beta 改提交版本。
- 稳定版发布后，用版本脚本把 `main` 的共享版本推进到下一个稳定目标（例如 `0.13.0`）一次。已经 tag 的版本不得移动或复用；修旧版必须发新版本。
