/**
 * In-memory server status and the `/mcp-connector status` slash command. Nothing here is
 * persisted: the command always renders the live state owned by this plugin
 * instance, so unloading the plugin removes both the state and the command.
 */
import type { CommandDefinition } from '@deepseek-ai/dsh-commands';
/** Runtime state of one configured server. */
export type ServerState = {
    state: 'disabled';
} | {
    state: 'connecting';
} | {
    state: 'connected';
    tools: number;
} | {
    state: 'reconnecting';
    attempt: number;
    maxAttempts: number;
    nextRetryAt?: number;
    lastError: string;
} | {
    state: 'authorizing';
    authorizationUrl?: string;
    lastError?: string;
} | {
    state: 'failed';
    error: string;
} | {
    state: 'conflict';
    message: string;
};
/** One status row as rendered by `/mcp-connector status`. */
export interface ServerStatusEntry {
    name: string;
    status: ServerState;
}
/** Explain the one-server-per-name rule when the built-in manager owns a name. */
export declare function builtInConflictMessage(name: string): string;
/** Explain why a server's tool registration was refused. */
export declare function toolConflictMessage(name: string, reason: string): string;
/** Explain why a server's resource provider registration was refused. */
export declare function resourceConflictMessage(name: string, reason: string): string;
/** Render one status row. */
export declare function formatStatus({ name, status }: ServerStatusEntry): string;
/** Render the whole `/mcp-connector status` response. */
export declare function renderStatuses(entries: readonly ServerStatusEntry[]): string;
/** Build the `/mcp-connector status` command definition. */
export declare function createStatusCommand(getEntries: () => readonly ServerStatusEntry[]): CommandDefinition;
