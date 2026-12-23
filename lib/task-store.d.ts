/**
 * Durable client-side records for MCP tasks. A record is keyed by server name
 * plus taskId and is written as soon as a task is created, then updated on
 * every observed status change. After a DSH restart the records let the plugin
 * reattach to still-live server tasks (tasks/get, tasks/result, ...) instead of
 * losing them with the old in-memory call.
 */
import { z } from 'zod';
import { type Domain } from '@deepseek-ai/dsh-storage-domain';
export declare const TaskRecordStatusSchema: z.ZodEnum<{
    working: "working";
    input_required: "input_required";
    completed: "completed";
    failed: "failed";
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
        working: "working";
        input_required: "input_required";
        completed: "completed";
        failed: "failed";
        cancelled: "cancelled";
    }>;
    createdAt: z.ZodString;
    updatedAt: z.ZodString;
    result: z.ZodOptional<z.ZodUnknown>;
    error: z.ZodOptional<z.ZodString>;
    answeredInputKeys: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export type TaskRecord = z.infer<typeof TaskRecordSchema>;
export declare const TASK_RECORD_DOMAIN: {
    name: string;
    version: number;
    layout: "per-record";
    tables: {
        tasks: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<string, {
            key: string;
            serverName: string;
            taskId: string;
            era: "modern" | "legacy";
            toolName: string;
            status: "working" | "input_required" | "completed" | "failed" | "cancelled";
            createdAt: string;
            updatedAt: string;
            result?: unknown;
            error?: string | undefined;
            answeredInputKeys?: string[] | undefined;
        }>;
    };
};
export type TaskRecordStore = {
    get(key: string): TaskRecord | undefined;
    list(): TaskRecord[];
    set(record: TaskRecord): Promise<void>;
};
export declare function taskRecordKey(serverName: string, taskId: string): string;
/** The production store over the DSH storage-domain facility. */
export declare class DomainTaskRecordStore implements TaskRecordStore {
    private readonly domain;
    private readonly table;
    constructor(domain: Domain<typeof TASK_RECORD_DOMAIN>);
    get(key: string): TaskRecord | undefined;
    list(): TaskRecord[];
    set(record: TaskRecord): Promise<void>;
    close(): Promise<void>;
}
/** Open the plugin's task domain when the profile has a storage-domain facility. */
export declare function openTaskRecordStore(ctx: {
    get(name: string): unknown;
}): Promise<DomainTaskRecordStore | undefined>;
