import type { IncomingMessage, ServerResponse } from 'node:http';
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
    /** Optional warning logger for failed writes. */
    onWarning?(message: string): void;
}
export declare class ServerAdminApi {
    private readonly options;
    private readonly revision;
    private readonly unregister;
    private mutating;
    private disposed;
    constructor(options: ServerAdminOptions);
    dispose(): void;
    private findConfigView;
    private handle;
}
export declare function createServerAdminApi(options: ServerAdminOptions): ServerAdminApi;
