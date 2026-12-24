import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerState } from './status.js';
/** Shared with client.js; same-origin authenticated route. */
export declare const SERVER_ADMIN_PATH = "/dsh-mcp-client/admin/servers";
export interface AdminConfigEntry {
    options?: {
        id?: unknown;
        name?: unknown;
        config?: unknown;
    };
}
export interface AdminConfigView {
    entry: AdminConfigEntry;
    inherited: Record<string, unknown>;
    override: Record<string, unknown>;
}
/** One registered tool as shown by the management page. */
export interface ServerAdminTool {
    /** Public DSH tool name (`mcp__<server>__<tool>`). */
    name: string;
    /** Raw MCP tool name used to persist per-tool disabled state. */
    rawName: string;
    description: string;
    /** JSON Schema the model fills when calling the tool. */
    inputSchema: Record<string, unknown>;
    /** Effective per-call timeout, inherited from this server's `toolCallTimeoutMs`. */
    timeoutMs: number;
    /** MCP tool execution metadata; null means the server did not declare task support. */
    taskSupport: 'required' | 'optional' | 'forbidden' | null;
    /** Whether this tool is currently registered with DSH. */
    enabled: boolean;
}
/** Live connection state and the tools this plugin currently exposes for a server. */
export interface ServerAdminRuntime {
    status: ServerState;
    tools: readonly ServerAdminTool[];
}
/** Resource listing returned by the management page's on-demand listResources action. */
export interface ServerAdminResourceList {
    /** MCP `resources/list` entries: uri, name, optional title, description, mimeType, size. */
    resources: readonly unknown[];
    /** MCP `resources/templates/list` entries: uriTemplate, name, optional title, description, mimeType. */
    resourceTemplates: readonly unknown[];
}
/** Prompt listing returned by the management page's on-demand listPrompts action. */
export interface ServerAdminPromptList {
    /** MCP `prompts/list` entries: name, optional title, description and argument declarations. */
    prompts: readonly unknown[];
}
/** Minimal face of `ctx.get('configEditor')` needed here. */
export interface ServerAdminConfigEditor {
    configuration(): readonly AdminConfigView[];
    editRow(entry: AdminConfigEntry, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>;
}
export interface ServerAdminRoute {
    kind: 'exact' | 'prefix';
    path: string;
    auth?: 'required' | 'anonymous' | ((request: unknown) => 'required' | 'anonymous' | 'deny');
    handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void | Promise<void>;
}
/** Minimal face of `ctx.get('webServer')` needed here. */
export interface ServerAdminWebServer {
    register(route: ServerAdminRoute): () => void;
}
export interface ServerAdminOptions {
    webServer: ServerAdminWebServer;
    configEditor: ServerAdminConfigEditor;
    packageName: string;
    /** Current resolved servers, from this plugin's active config. */
    getServers(): Record<string, unknown>;
    /** Live state of the current plugin generation, keyed by serverName. */
    getRuntime(): Record<string, ServerAdminRuntime>;
    /** Immediately retry one live connection without starting browser authorization. */
    reconnect(serverName: string): Promise<void>;
    /** Explicit OAuth authorization (may return as soon as the browser flow is pending). */
    authorize(serverName: string): Promise<'authorized' | 'pending'>;
    /** Clear the saved OAuth grant and return the server to its passive authorizing state. */
    clearOAuth(serverName: string): Promise<void>;
    /** List the resources and resource templates advertised by one live server. */
    listResources(serverName: string): Promise<ServerAdminResourceList>;
    /** List the prompt templates advertised by one live server. */
    listPrompts(serverName: string): Promise<ServerAdminPromptList>;
    /** Optional warning logger for failed writes. */
    onWarning?(message: string): void;
}
export declare class ServerAdminApi {
    private readonly options;
    private readonly revision;
    private readonly unregister;
    private readonly activeActions;
    private mutating;
    private disposed;
    constructor(options: ServerAdminOptions);
    dispose(): void;
    private findConfigView;
    private handle;
    /** Serialize the active server list in a portable, standard `.mcp.json` shape. */
    private handleExport;
    /** Parse a JSON/YAML config document and replace or merge the active server list. */
    private handleImport;
    private handleAction;
}
export declare function createServerAdminApi(options: ServerAdminOptions): ServerAdminApi;
