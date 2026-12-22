/**
 * Bridge MCP `tools/list` entries to DSH tool definitions and register them
 * transactionally: either the server's whole tool set is available, or none
 * of it is.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Tool } from '@modelcontextprotocol/client';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { McpConnection } from './connection.js';
/** Raised when a tool name cannot be registered (typically a foreign collision). */
export declare class ToolConflictError extends Error {
    constructor(message: string, options?: ErrorOptions);
}
/** Inputs for turning one server's `tools/list` result into DSH definitions. */
export interface ToolBridgeOptions {
    serverName: string;
    tools: readonly Tool[];
    connection: Pick<McpConnection, 'callTool'>;
}
/**
 * Build one DSH definition per upstream tool, using the shared MCP result
 * projection (`createMcpToolDefinition`) but a connection we own.
 */
export declare function buildToolDefinitions(ctx: Context, options: ToolBridgeOptions): ToolDefinition[];
/**
 * Register every definition under ctx.tools; on any failure dispose exactly
 * what this call registered and throw {@link ToolConflictError}.
 * @returns a single idempotent disposer that removes the whole set.
 */
export declare function registerToolDefinitions(ctx: Context, definitions: readonly ToolDefinition[]): () => void;
