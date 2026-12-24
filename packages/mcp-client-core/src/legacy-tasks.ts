/**
 * Wire schemas for the 2025-11-25 (legacy) Tasks specification. The SDK 2.6
 * keeps the types only as deprecated compatibility vocabulary without a
 * runtime, so these minimal schemas supply the result validation used by the
 * custom-request overload of Client.request().
 */
import { z } from 'zod'

export const LegacyTaskStatusSchema = z.enum([
  'working',
  'input_required',
  'completed',
  'failed',
  'cancelled',
])

/** The Task shape returned by CreateTaskResult, tasks/get, and tasks/cancel. */
export const LegacyTaskSchema = z.object({
  taskId: z.string(),
  status: LegacyTaskStatusSchema,
  ttl: z.union([z.number(), z.null()]),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  pollInterval: z.number().optional(),
  statusMessage: z.string().optional(),
}).passthrough()

export type LegacyTask = z.infer<typeof LegacyTaskSchema>

/** A task-augmented tools/call may return the task handle or an ordinary result. */
export const LegacyCallToolResponseSchema = z.union([
  z.object({ task: LegacyTaskSchema }).passthrough(),
  z.record(z.string(), z.unknown()),
])

/** tasks/result has the shape of the original request's result (CallToolResult for tools/call). */
export const LegacyTaskResultSchema = z.record(z.string(), z.unknown())

/** 2025-11-25 tasks/list result: a page of Task objects plus an optional cursor. */
export const LegacyTaskListResultSchema = z.object({
  tasks: z.array(LegacyTaskSchema),
  nextCursor: z.string().optional(),
}).passthrough()

export type LegacyTaskListResult = z.infer<typeof LegacyTaskListResultSchema>
