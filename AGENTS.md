# AGENTS.md

## 版本推进约定

详细流程见 [../agent-knowledge/releasing.md](../agent-knowledge/releasing.md)。这是本仓库的强制约定：

- **开始任何一轮改动前先确定并写入下一个版本号**，不要在已经打过 tag 的版本号下继续开发。
  - 功能/行为变更：推进次版本号，例如 `0.9.0 → 0.10.0`
  - 热修复：推进 patch 版本，例如 `0.9.0 → 0.9.1`
  - 从零开始：先定 `0.1.0`，开发和测试完成后再发布并打 tag；发布后即可推进到下一个版本
- 先更新所有版本位置：`package.json`、`package-lock.json`、`src/version.ts`、README 的 tarball 文件名，以及 `CHANGELOG.md` 的对应段落。
- 开发和测试完成后，再确认/更新 README、CHANGELOG 和其他文档，运行 `npm test` 与 `npm run typecheck`，执行 `npm pack`（产物在 `dist/`），并用该 tarball 做安装验收。
- 所有改动提交、工作区干净后，在最终发布 commit 上创建 annotated tag：`git tag -a vX.Y.Z -m "vX.Y.Z"`。
- 已经存在的版本 tag 不得移动。已打 tag 的版本不再追加功能；发现问题时先推进到新的 patch 版本。
- 正常版本发布并打 tag 后，可以立刻把版本号推进到下一个目标版本（例如 `0.9.0 → 0.10.0`），不用等下一次具体改动；之后的改动都在新版本号下进行。热修复发布并打 tag 后同样如此。
