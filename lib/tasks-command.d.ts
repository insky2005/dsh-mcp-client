/**
 * `/mcp-connector tasks`: list the durable client-side MCP task records and show the
 * result of tasks that completed while no original tool call was waiting
 * (most importantly, after a DSH restart).
 */
import type { CommandDefinition } from '@deepseek-ai/dsh-commands';
import type { TaskRecord } from './task-store.js';
import type { LegacyTask } from './legacy-tasks.js';
export declare function renderTasks(records: readonly TaskRecord[], filter: string): string;
export declare function createTasksCommand(getRecords: () => readonly TaskRecord[]): CommandDefinition;
/** `/mcp-connector task-list`: query 2025-11-25 `tasks/list` on legacy servers that declare it. */
export declare function createTaskListCommand(options: {
    serverNames: readonly string[];
    list: (serverName: string, signal: AbortSignal) => Promise<LegacyTask[] | undefined>;
}): CommandDefinition;
