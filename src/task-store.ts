/**
 * Durable client-side records for MCP tasks. A record is keyed by server name
 * plus taskId and is written as soon as a task is created, then updated on
 * every observed status change. After a DSH restart the records let the plugin
 * reattach to still-live server tasks (tasks/get, tasks/result, ...) instead of
 * losing them with the old in-memory call.
 */
import { z } from 'zod'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'

export const TaskRecordStatusSchema = z.enum([
  'working',
  'input_required',
  'completed',
  'failed',
  'cancelled',
])

export const TaskRecordSchema = z.object({
  /** `JSON.stringify([serverName, taskId])`, stable across process restarts. */
  key: z.string(),
  serverName: z.string(),
  taskId: z.string(),
  /** Which Tasks vocabulary the server connection was speaking when the task was created. */
  era: z.enum(['modern', 'legacy']),
  toolName: z.string(),
  status: TaskRecordStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Final CallToolResult for completed tasks (kept so restart recovery can retrieve it). */
  result: z.unknown().optional(),
  /** Human-readable failure/cancellation reason for terminal failures. */
  error: z.string().optional(),
  /** 2026 inputRequest keys already answered for this task (dedupe across restarts). */
  answeredInputKeys: z.array(z.string()).optional(),
})

export type TaskRecord = z.infer<typeof TaskRecordSchema>

export const TASK_RECORD_DOMAIN = defineDomain({
  name: 'dsh_mcp_client_tasks',
  version: 1,
  layout: 'per-record',
  tables: { tasks: domainTable<string, TaskRecord>(TaskRecordSchema) },
})

export type TaskRecordStore = {
  get(key: string): TaskRecord | undefined
  list(): TaskRecord[]
  set(record: TaskRecord): Promise<void>
}

export function taskRecordKey(serverName: string, taskId: string): string {
  return JSON.stringify([serverName, taskId])
}

/** The production store over the DSH storage-domain facility. */
export class DomainTaskRecordStore implements TaskRecordStore {
  private readonly table

  constructor(private readonly domain: Domain<typeof TASK_RECORD_DOMAIN>) {
    this.table = this.domain.table('tasks')
  }

  get(key: string): TaskRecord | undefined {
    return this.table.get(key)
  }

  list(): TaskRecord[] {
    return [...this.table.entries()].map(([, record]) => record)
  }

  async set(record: TaskRecord): Promise<void> {
    await this.table.put(record.key, record)
  }

  async close(): Promise<void> {
    await this.domain.close()
  }
}

/** Open the plugin's task domain when the profile has a storage-domain facility. */
export async function openTaskRecordStore(
  ctx: { get(name: string): unknown },
): Promise<DomainTaskRecordStore | undefined> {
  const facility = ctx.get('storageDomain') as
    | { open(spec: typeof TASK_RECORD_DOMAIN): Promise<Domain<typeof TASK_RECORD_DOMAIN>> }
    | undefined
  if (facility === undefined) return undefined
  return new DomainTaskRecordStore(await facility.open(TASK_RECORD_DOMAIN))
}
