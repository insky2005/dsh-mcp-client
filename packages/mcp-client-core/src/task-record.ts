/** Durable record shape shared by Core and host persistence adapters. */
import { z } from 'zod'

export const TaskRecordStatusSchema = z.enum(['working', 'input_required', 'completed', 'failed', 'cancelled'])

export const TaskRecordSchema = z.object({
  key: z.string(),
  serverName: z.string(),
  taskId: z.string(),
  era: z.enum(['modern', 'legacy']),
  toolName: z.string(),
  status: TaskRecordStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  result: z.unknown().optional(),
  error: z.string().optional(),
  answeredInputKeys: z.array(z.string()).optional(),
})

export type TaskRecord = z.infer<typeof TaskRecordSchema>

export interface TaskRecordStore {
  get(key: string): TaskRecord | undefined
  list(): TaskRecord[]
  set(record: TaskRecord): Promise<void>
}

export function taskRecordKey(serverName: string, taskId: string): string {
  return JSON.stringify([serverName, taskId])
}

/** Ephemeral default store. Hosts that need restart recovery supply a durable port. */
export class MemoryTaskRecordStore implements TaskRecordStore {
  private readonly records = new Map<string, TaskRecord>()

  get(key: string): TaskRecord | undefined { return this.records.get(key) }
  list(): TaskRecord[] { return [...this.records.values()] }
  async set(record: TaskRecord): Promise<void> { this.records.set(record.key, record) }
}
