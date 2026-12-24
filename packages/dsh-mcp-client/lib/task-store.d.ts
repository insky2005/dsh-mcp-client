/** DSH storage adapter for the host-neutral task record contract. */
import { type Domain } from '@deepseek-ai/dsh-storage-domain';
import { type TaskRecord, type TaskRecordStore } from '@insky2005/mcp-client-core';
export { TaskRecordSchema, TaskRecordStatusSchema, taskRecordKey } from '@insky2005/mcp-client-core';
export type { TaskRecord, TaskRecordStore } from '@insky2005/mcp-client-core';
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
            status: "failed" | "working" | "input_required" | "completed" | "cancelled";
            createdAt: string;
            updatedAt: string;
            result?: unknown;
            error?: string | undefined;
            answeredInputKeys?: string[] | undefined;
        }>;
    };
};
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
