# ADR 0001: MCP Tasks 扩展的执行模型（v0.6.0）

- 状态：Accepted
- 日期：2026-12-23
- 适用：`io.modelcontextprotocol/tasks` 扩展（MCP `2026-07-28`）

## 背景

MCP Tasks 扩展允许 server 对 `tools/call` 返回 `resultType: "task"` 的异步句柄。
之后 client 通过 `tasks/get` 轮询；`input_required` 时通过 `tasks/update` 提交
`inputResponses`；可调用 `tasks/cancel` 请求取消。最终 `completed` 的 `result`
是一个 `CallToolResult`。

DSH 自己也有一套 `ctx.jobs` 后台任务 registry（`dsh-jobs` / `dsh-tool-jobs`），
按 Session 所有权管理，提供 job id、输出 ring、等待和取消。原始的 v0.6 计划
因此写的是“先写 ADR，接 DSH 的 job 生命周期”。

本次同时把 `@modelcontextprotocol/client` / `@modelcontextprotocol/server` 升级
到 2.6.0：2.2.0 没有 2026 Tasks 扩展运行时，2.6.0 提供
`@modelcontextprotocol/client/ext/tasks` 的 `TasksClientExtension`。

## 选项

1. **每个 MCP task 建一个 DSH job。**
   - 优点：模型可以继续做别的事，用现有 job 工具等待/读取/终止。
   - 代价：原来的 `tools/call` 结果变成“已启动 job”；要另造一层 task id ↔ job id
     映射、job 结果 string 对 CallToolResult 的投影，并处理 job 被 kill、Session
     结束、插件卸载与远端 task 状态不一致。
   - `dsh-jobs-local` 自己也不是跨进程持久的；还不能因此满足“任务重启后恢复”。
2. **在原来的 tool execution 内 inline 轮询。**
   - 优点：沿用 `createMcpToolDefinition` 的 CallToolResult 路径（content、
     structuredContent、isError 都不丢），沿用 DSH 的 tool timeout / cancel 语义；
     不需要第二套状态机。
   - 代价：task 完成前 tool call 仍占着；`toolCallTimeoutMs` 仍然限制总等待时间；
     进程重启后不恢复。
3. 增加专用 `/mcp-task` 命令和模型工具。属于新的产品面，当前不做。

## 决定

**v0.6.0 采用方案 2（inline polling），不把 MCP task 映射成 DSH job。**

- `TasksClientExtension.callTool()` 返回 task 时，在同一个 `runRequest` 生命周期内
  用 `TasksClientExtension.waitFor()` 轮询。
- `input_required` 快照通过同一个 `ctx.userQuestions` 回调转成 `tasks/update`；
  同一 key 在一次 task 内只回答一次。
- `toolCallTimeoutMs` 仍约束整个调用；caller abort / timeout / 无法回答 input 时
  best-effort 发送 `tasks/cancel` 并让工具调用失败。
- 不订阅 `notifications/tasks`，只轮询（协议允许）。
- 不在 v0.6.0 做 `ctx.jobs` 映射，也不持久化 taskId 用于进程重启恢复。

## 后果

- 模型看到的行为和普通 MCP tool 一致，只是可能等待更久；需要更长等待时由用户调高
  `toolCallTimeoutMs`。
- 没有 task 重启恢复（这是协议 SHOULD，不是 MUST）。
- 如果之后确实需要“任务在后台继续、模型先做别的”，再接 `ctx.jobs`；届时仍需
  解决 CallToolResult → job output 的建模，不应在 v0.6.0 草率引入第二套生命周期。


## Addendum（2025-11-25 legacy Tasks）

后续补充了 2025-11-25 的 legacy Tasks 语义，也沿用上面的 inline polling 决策：

- 只在 server `tasks.requests.tools.call` 存在且 tool `execution.taskSupport: required` 时，发送带 `task: {}` 的 `tools/call`。
- 轮询 `tasks/get`；`input_required` 时调用 `tasks/result`，server 发来的普通 `elicitation/create` 请求仍由 `ctx.userQuestions` 处理；`tasks/result` 返回最终 `CallToolResult`。
- 超时/取消时 best-effort 调用 legacy `tasks/cancel`。
- SDK 2.6 对 2025 Tasks 只有类型/wire schemas，没有 runtime；本插件在 `src/legacy-tasks.ts` 写 zod result schema，并通过带 result schema 的 `Client.request(request, schema)` 适配。
- 仍然不把 task 映射成 DSH job；仍不持久化 taskId。


## Addendum（v0.6.1：taskId 持久化、重启恢复、task 通知）

v0.6.1 将 v0.6.0 的“不持久化 taskId、不订阅 task 通知”补充为：

- 通过 DSH `storageDomain` 的 `dsh_mcp_client_tasks` domain（`tasks` table）持久化 task 记录（serverName/taskId/era/toolName/status、最终结果）；启动时对未终结的记录用原 `tasks/get` / `tasks/result` 流程恢复，恢复任务没有 `toolCallTimeoutMs` 截止，也不在插件卸载时 cancel。
- 2026 Task 创建后发送 `subscriptions/listen`，filter 为 `taskIds: [taskId]`，处理 `notifications/tasks`；2025 处理可选的 `notifications/tasks/status`。通知只用作唤醒轮询，不作为可信快照，轮询仍是 fallback。
- 增加 `/mcp-tasks` 查询记录和恢复结果。
- 仍然不把 task 映射成 DSH job；恢复后的结果不会自动注入旧的 tool call。


## Addendum（v0.6.2：补齐规范中的 Tasks 行为）

- 2026 CreateTaskResult 不再限于 tools/call：覆盖本插件实际发出的 tools/list、prompts/list、prompts/get、resources/list、resources/templates/list、resources/read、completion/complete。在 client.request 的统一入口接受 task 结果，跟随完成后用 SDK `specTypeSchemas` 校验原方法的最终 result；保留 SDK 各 typed list 方法的分页/缓存。
- 2025 实现 `tasks/list`（cursor 分页）并声明 client `tasks.list` capability；新增 `/mcp-task-list` 命令。
- 2025 `related-task` metadata：server 的 elicitation 请求带 related-task 时，client 的 elicitation 响应回带同一个 `_meta` 值（遵循 2025-11-25 Tasks 规范）。
- 持久化已回答 inputRequest keys，重启恢复时继续去重。
