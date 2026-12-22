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
 */
import { Client, StreamableHTTPClientTransport, } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess';
import { describeError } from './errors.js';
import { CLIENT_NAME, CLIENT_VERSION } from './version.js';
/** Build the SDK transport for one resolved server config. */
export function createTransport(config) {
    switch (config.transport) {
        case 'stdio':
            return new StdioClientTransport({
                command: config.command,
                args: config.args,
                // Never pass the whole parent environment to an MCP server: the DSH
                // helper removes credential-shaped variables and stale DSH_* facts.
                env: { ...scrubbedParentEnv(), ...config.env },
                ...config.cwd === undefined || config.cwd === '' ? {} : { cwd: config.cwd },
            });
        case 'streamable-http':
            return new StreamableHTTPClientTransport(new URL(config.url), {
                requestInit: { headers: config.headers },
            });
    }
}
/**
 * Owns one MCP `Client` and its lifecycle. `connect()` records failures in
 * `status` instead of letting one bad server break the plugin.
 */
export class McpConnection {
    name;
    config;
    /** Provider registered with `ctx.mcpResources` while this connection is live. */
    resources;
    client;
    transport;
    currentStatus = { state: 'connecting' };
    closing;
    closedByUs = false;
    constructor(name, config) {
        this.name = name;
        this.config = config;
        this.client = new Client({ name: CLIENT_NAME, version: CLIENT_VERSION }, {
            // v0.1 declares no client capabilities (no elicitation, sampling or roots).
            capabilities: {},
            // The SDK defaults to the legacy 2025 handshake. Opt into probing
            // `server/discover` first so both 2026-07-28 and older servers work.
            versionNegotiation: { mode: 'auto' },
        });
        this.transport = createTransport(config);
        this.resources = {
            request: (request, exec) => this.requestResource(request, exec.signal),
        };
        this.client.onclose = () => {
            if (this.closedByUs)
                return;
            if (this.currentStatus.state === 'connected' || this.currentStatus.state === 'connecting') {
                this.currentStatus = { state: 'failed', error: 'connection closed' };
            }
        };
    }
    /** Latest connection state, read by `/mcp-status`. */
    get status() {
        return this.currentStatus;
    }
    /** Protocol revision negotiated by the SDK, when connected. */
    get protocolVersion() {
        try {
            return this.client.getNegotiatedProtocolVersion();
        }
        catch {
            return undefined;
        }
    }
    /**
     * Connect and list the server's tools. Rejects (after recording `failed`)
     * when either step fails; the caller decides how to report it.
     */
    async connect() {
        try {
            await this.client.connect(this.transport);
            if (this.closedByUs)
                throw new Error('connection was closed during startup');
            const capabilities = this.client.getServerCapabilities();
            const tools = capabilities?.tools === undefined
                ? []
                // No cursor: the SDK aggregates every page (bounded by its page cap).
                : (await this.client.listTools(undefined, { cacheMode: 'refresh' })).tools;
            if (this.closedByUs)
                throw new Error('connection was closed during startup');
            this.currentStatus = { state: 'connected', tools: tools.length };
            return tools;
        }
        catch (error) {
            this.currentStatus = { state: 'failed', error: describeError(error) };
            await this.dispose().catch(() => undefined);
            throw new Error(`mcp-client(${this.name}): connection failed: ${describeError(error)}`, { cause: error });
        }
    }
    /**
     * Forward one `tools/call`, combining the caller's cancellation with a
     * per-call timeout. Errors always name the server and upstream tool.
     */
    async callTool(rawName, args, signal) {
        if (this.currentStatus.state !== 'connected') {
            const detail = this.currentStatus.state === 'failed' ? this.currentStatus.error : 'server is not connected';
            throw new Error(`mcp-client(${this.name}): tool "${rawName}" cannot run: ${detail}`);
        }
        if (signal.aborted) {
            throw new Error(`mcp-client(${this.name}): tool "${rawName}" was cancelled`, { cause: signal.reason });
        }
        const timeoutMs = this.config.toolCallTimeoutMs;
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const combined = AbortSignal.any([signal, timeoutSignal]);
        try {
            return await this.client.callTool({ name: rawName, arguments: args }, { signal: combined, timeout: timeoutMs });
        }
        catch (error) {
            if (signal.aborted) {
                throw new Error(`mcp-client(${this.name}): tool "${rawName}" was cancelled`, { cause: signal.reason });
            }
            if (timeoutSignal.aborted) {
                throw new Error(`mcp-client(${this.name}): tool "${rawName}" timed out after ${timeoutMs} ms`, { cause: error });
            }
            throw new Error(`mcp-client(${this.name}): tool "${rawName}" failed: ${describeError(error)}`, { cause: error });
        }
    }
    /**
     * Run one resource operation with the same timeout and cancellation
     * semantics as a tool call. The SDK owns cursor paging; an explicit cursor
     * is passed through unchanged.
     */
    async requestResource(request, signal) {
        const label = request.method === 'resources/read'
            ? `resource request "${request.method}" for ${JSON.stringify(request.uri)}`
            : `resource request "${request.method}"`;
        if (this.currentStatus.state !== 'connected') {
            const detail = this.currentStatus.state === 'failed' ? this.currentStatus.error : 'server is not connected';
            throw new Error(`mcp-client(${this.name}): ${label} cannot run: ${detail}`);
        }
        if (signal.aborted) {
            throw new Error(`mcp-client(${this.name}): ${label} was cancelled`, { cause: signal.reason });
        }
        const timeoutMs = this.config.toolCallTimeoutMs;
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const combined = AbortSignal.any([signal, timeoutSignal]);
        const options = { signal: combined, timeout: timeoutMs };
        const listable = this.client.getServerCapabilities()?.resources !== undefined;
        try {
            switch (request.method) {
                case 'resources/list':
                    return (listable
                        ? await this.client.listResources(request.cursor === undefined ? undefined : { cursor: request.cursor }, options)
                        : { resources: [] });
                case 'resources/templates/list':
                    return (listable
                        ? await this.client.listResourceTemplates(request.cursor === undefined ? undefined : { cursor: request.cursor }, options)
                        : { resourceTemplates: [] });
                case 'resources/read':
                    return (await this.client.readResource({ uri: request.uri }, options));
                default: {
                    const unsupported = request;
                    throw new Error(`mcp-client(${this.name}): unsupported ${JSON.stringify(unsupported)}`);
                }
            }
        }
        catch (error) {
            if (signal.aborted) {
                throw new Error(`mcp-client(${this.name}): ${label} was cancelled`, { cause: signal.reason });
            }
            if (timeoutSignal.aborted) {
                throw new Error(`mcp-client(${this.name}): ${label} timed out after ${timeoutMs} ms`, { cause: error });
            }
            throw new Error(`mcp-client(${this.name}): ${label} failed: ${describeError(error)}`, { cause: error });
        }
    }
    /** Close the SDK client (and, for stdio, its child process). Idempotent. */
    dispose() {
        if (this.closing !== undefined)
            return this.closing;
        this.closedByUs = true;
        if (this.currentStatus.state === 'connected' || this.currentStatus.state === 'connecting') {
            this.currentStatus = { state: 'failed', error: 'connection closed' };
        }
        this.closing = Promise.resolve()
            .then(() => this.client.close())
            .then(() => undefined, () => undefined);
        return this.closing;
    }
}
