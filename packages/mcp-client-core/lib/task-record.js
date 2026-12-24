/** Durable record shape shared by Core and host persistence adapters. */
import { z } from 'zod';
export const TaskRecordStatusSchema = z.enum(['working', 'input_required', 'completed', 'failed', 'cancelled']);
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
});
export function taskRecordKey(serverName, taskId) {
    return JSON.stringify([serverName, taskId]);
}
/** Ephemeral default store. Hosts that need restart recovery supply a durable port. */
export class MemoryTaskRecordStore {
    records = new Map();
    get(key) { return this.records.get(key); }
    list() { return [...this.records.values()]; }
    async set(record) { this.records.set(record.key, record); }
}
