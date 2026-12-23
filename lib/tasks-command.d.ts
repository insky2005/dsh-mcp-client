/**
 * `/mcp-tasks`: list the durable client-side MCP task records and show the
 * result of tasks that completed while no original tool call was waiting
 * (most importantly, after a DSH restart).
 */
import type { CommandDefinition } from '@deepseek-ai/dsh-commands';
import type { TaskRecord } from './task-store.js';
export declare function renderTasks(records: readonly TaskRecord[], filter: string): string;
export declare function createTasksCommand(getRecords: () => readonly TaskRecord[]): CommandDefinition;
