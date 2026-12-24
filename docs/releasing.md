# 版本推进与发布约定

版本号在开始一轮工作前确定。**不要在已经打过 tag 的版本号下继续做改动。**

## 版本类型

- 功能版本：`0.x.0 → 0.(x+1).0`，例如 `0.1.0 → 0.2.0`。在 `1.0.0` 之前，行为变化或破坏性调整都走新的次版本号。
- 热修复版本：`0.x.y → 0.x.(y+1)`，例如 `0.1.0 → 0.1.1`。只做修复，不夹带新功能或大规模重构。
- 稳定版之后按 SemVer 使用 `major.minor.patch`。

## 正常功能开发

1. **先定版本**：开始开发前选定下一个版本号，例如 `0.2.0`。
2. 立即把版本号写入：
   - `package.json`
   - `package-lock.json`
   - `src/version.ts` 的 `CLIENT_VERSION`
   - README 安装示例中的 tarball 文件名，以及文档里写明的版本号
   - `CHANGELOG.md` 对应的新版本段落
3. 在新版本号下开发并补测试；CHANGELOG 可以先写“开发中”，发布前再定稿日期。
4. **开发与测试完成后**：
   - 核对 README、CHANGELOG、`docs/` 与实际行为一致
   - 跑全量测试和类型检查
   - `npm pack`，确认产物位于 `dist/` 且文件列表正确
   - 重新安装 tarball 做一次安装验收
   - 提交所有改动，保证工作区干净
5. **发布并打 tag**：在最终发布 commit 上创建 annotated tag：
   ```sh
   git tag -a v0.2.0 -m "v0.2.0"
   ```
   不要移动已经存在的版本 tag。有远端时再推送 commit 与 tag。
6. **下一轮推进**：需要继续改动前，先把版本号推进到下一个目标版本（如 `0.3.0`），再从第 2 步开始。

## 热修复

1. 先确定并写入 patch 版本，例如 `0.1.1`。
2. 只做修复并补回归测试。
3. 更新 CHANGELOG、执行测试、打包并安装验收。
4. 提交后在修复 commit 上打 tag，例如 `git tag -a v0.1.1 -m "v0.1.1"`。
5. 下一轮继续工作前再推进到新的版本号。

## 发布前检查

- `package.json`、`package-lock.json`、`src/version.ts` 和文档中的版本一致
- CHANGELOG 有对应版本段落，且不含实际未发生的改动
- `npm test` 通过；`npm run typecheck` 通过
- `npm pack` 输出到 `dist/`，tarball 内容和安装后的版本都正确
- 发布 commit 已提交，工作区干净，tag 指向该 commit
- 已经 tag 的版本不再追加改动；发现遗漏时应打新的 patch 版本
