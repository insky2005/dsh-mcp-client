/**
 * One external MCP server connection: the official SDK `Client` plus the
 * transport chosen by that server's config.
 *
 * v0.1 deliberately has no reconnect loop. A connection that is lost turns
 * its status into `failed` and later tool calls fail with a readable error;
 * reloading the plugin or editing the config reconnects from scratch.
 *
 * v0.2 adds resource access on the same connection (`resources/list`,
 * `resources/templates/list`, `resources/read`), exposed through the shared
 * `@deepseek-ai/dsh-mcp-resources` tools.
 *
 * v0.3 adds prompt listing and retrieval for the `/mcp-prompt` command. Prompts
 * are conversation templates, not model tools, and are never registered on
 * `ctx.tools`.
 */
import { type GetPromptResult, type ListPromptsResult, type Tool, type Transport } from '@modelcontextprotocol/client';
import type { McpResourceProvider } from '@deepseek-ai/dsh-mcp-resources';
import type { ServerConfig } from './config.js';
import type { ServerState } from './status.js';
/** Build the SDK transport for one resolved server config. */
export declare function createTransport(config: ServerConfig): Transport;
/**
 * Owns one MCP `Client` and its lifecycle. `connect()` records failures in
 * `status` instead of letting one bad server break the plugin.
 */
export declare class McpConnection {
    readonly name: string;
    readonly config: ServerConfig;
    /** Provider registered with `ctx.mcpResources` while this connection is live. */
    readonly resources: McpResourceProvider;
    private readonly client;
    private readonly transport;
    private currentStatus;
    private closing;
    private closedByUs;
    constructor(name: string, config: ServerConfig);
    /** Latest connection state, read by `/mcp-status`. */
    get status(): ServerState;
    /** Protocol revision negotiated by the SDK, when connected. */
    get protocolVersion(): string | undefined;
    /**
     * Connect and list the server's tools. Rejects (after recording `failed`)
     * when either step fails; the caller decides how to report it.
     */
    connect(): Promise<Tool[]>;
    /**
     * Shared cancellation, timeout, connection-state and error-context wrapper
     * for every MCP request made over this connection.
     */
    private runRequest;
    /**
     * Forward one `tools/call`, combining the caller's cancellation with a
     * per-call timeout. Errors always name the server and upstream tool.
     */
    callTool(rawName: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
    /**
     * Run one resource operation with the same timeout and cancellation
     * semantics as a tool call. The SDK owns cursor paging; an explicit cursor
     * is passed through unchanged.
     */
    private requestResource;
    /** List every prompt advertised by the server (the SDK aggregates pages). */
    listPrompts(signal: AbortSignal): Promise<ListPromptsResult['prompts']>;
    /** Fetch one prompt, forwarding string arguments unchanged. */
    getPrompt(rawName: string, args: Record<string, string> | undefined, signal: AbortSignal): Promise<GetPromptResult>;
    /** Close the SDK client (and, for stdio, its child process). Idempotent. */
    dispose(): Promise<void>;
}
