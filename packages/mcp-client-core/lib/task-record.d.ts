/** Durable record shape shared by Core and host persistence adapters. */
import { z } from 'zod';
export declare const TaskRecordStatusSchema: z.ZodEnum<{
    failed: "failed";
    working: "working";
    input_required: "input_required";
    completed: "completed";
    cancelled: "cancelled";
}>;
export declare const TaskRecordSchema: z.ZodObject<{
    key: z.ZodString;
    serverName: z.ZodString;
    taskId: z.ZodString;
    era: z.ZodEnum<{
        modern: "modern";
        legacy: "legacy";
    }>;
    toolName: z.ZodString;
    status: z.ZodEnum<{
        failed: "failed";
        working: "working";
        input_required: "input_required";
        completed: "completed";
        cancelled: "cancelled";
    }>;
    createdAt: z.ZodString;
    updatedAt: z.ZodString;
    result: z.ZodOptional<z.ZodUnknown>;
    error: z.ZodOptional<z.ZodString>;
    answeredInputKeys: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export type TaskRecord = z.infer<typeof TaskRecordSchema>;
export interface TaskRecordStore {
    get(key: string): TaskRecord | undefined;
    list(): TaskRecord[];
    set(record: TaskRecord): Promise<void>;
}
export declare function taskRecordKey(serverName: string, taskId: string): string;
/** Ephemeral default store. Hosts that need restart recovery supply a durable port. */
export declare class MemoryTaskRecordStore implements TaskRecordStore {
    private readonly records;
    get(key: string): TaskRecord | undefined;
    list(): TaskRecord[];
    set(record: TaskRecord): Promise<void>;
}
