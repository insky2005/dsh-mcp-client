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
 *
 * v0.4 declares the form-mode elicitation capability, routes legacy
 * `elicitation/create` requests and 2026-07-28 `input_required` rounds through
 * the SDK driver, and answers them with DSH's user-questions service.
 */
import { Client, StreamableHTTPClientTransport, } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess';
import { describeError } from './errors.js';
import { CLIENT_NAME, CLIENT_VERSION } from './version.js';
/** Maximum SDK input-required retry rounds for one MCP request. */
const MAX_INPUT_REQUIRED_ROUNDS = 10;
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
    /**
     * Caller agents of in-flight requests. A legacy (2025-era) server can send
     * `elicitation/create` without a protocol-level link to the originating
     * request, so an active context is the only attribution available there.
     */
    activeAgents = [];
    constructor(name, config, options = {}) {
        this.name = name;
        this.config = config;
        this.client = new Client({ name: CLIENT_NAME, version: CLIENT_VERSION }, {
            // Only claim elicitation when a handler is actually installed. No
            // sampling, roots or URL-mode elicitation support is declared.
            capabilities: options.elicit === undefined ? {} : { elicitation: { form: {} } },
            // The SDK defaults to the legacy 2025 handshake. Opt into probing
            // `server/discover` first so both 2026-07-28 and older servers work.
            versionNegotiation: { mode: 'auto' },
            // The SDK driver fulfils 2026-07-28 input_required rounds through the
            // registered elicitation handler and retries until a complete result
            // or this round cap. The outer per-call timeout still bounds the whole
            // flow.
            inputRequired: { autoFulfill: true, maxRounds: MAX_INPUT_REQUIRED_ROUNDS },
        });
        this.transport = createTransport(config);
        this.resources = {
            request: (request, exec) => this.requestResource(request, exec.signal, exec.agent),
        };
        if (options.elicit !== undefined) {
            const elicit = options.elicit;
            this.client.setRequestHandler('elicitation/create', async (request, ctx) => await elicit(request, ctx.mcpReq.signal, this.activeCallerAgent()));
        }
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
     * Shared cancellation, timeout, connection-state and error-context wrapper
     * for every MCP request made over this connection.
     */
    async runRequest(signal, description, agent, run) {
        if (this.currentStatus.state !== 'connected') {
            const detail = this.currentStatus.state === 'failed' ? this.currentStatus.error : 'server is not connected';
            throw new Error(`mcp-client(${this.name}): ${description} cannot run: ${detail}`);
        }
        if (signal.aborted) {
            throw new Error(`mcp-client(${this.name}): ${description} was cancelled`, { cause: signal.reason });
        }
        const timeoutMs = this.config.toolCallTimeoutMs;
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const combined = AbortSignal.any([signal, timeoutSignal]);
        const options = { signal: combined, timeout: timeoutMs };
        this.activeAgents.push(agent);
        try {
            return await run(options);
        }
        catch (error) {
            if (signal.aborted) {
                throw new Error(`mcp-client(${this.name}): ${description} was cancelled`, { cause: signal.reason });
            }
            if (timeoutSignal.aborted) {
                throw new Error(`mcp-client(${this.name}): ${description} timed out after ${timeoutMs} ms`, { cause: error });
            }
            throw new Error(`mcp-client(${this.name}): ${description} failed: ${describeError(error)}`, { cause: error });
        }
        finally {
            this.activeAgents.pop();
        }
    }
    /**
     * The single calling agent of the active requests, used for legacy
     * server-initiated elicitation (which carries no request correlation).
     * Refuse to guess when concurrent requests belong to different agents.
     */
    activeCallerAgent() {
        const agents = new Map();
        for (const agent of this.activeAgents)
            if (agent !== undefined)
                agents.set(agent.id, agent);
        if (agents.size > 1) {
            throw new Error(`mcp-client(${this.name}): cannot attribute a legacy elicitation request because requests from `
                + `${agents.size} different agents are in flight`);
        }
        return agents.values().next().value;
    }
    /**
     * Forward one `tools/call`, combining the caller's cancellation with a
     * per-call timeout. Errors always name the server and upstream tool.
     */
    async callTool(rawName, args, signal, agent) {
        return await this.runRequest(signal, `tool "${rawName}"`, agent, options => this.client.callTool({ name: rawName, arguments: args }, options));
    }
    /**
     * Run one resource operation with the same timeout and cancellation
     * semantics as a tool call. The SDK owns cursor paging; an explicit cursor
     * is passed through unchanged.
     */
    async requestResource(request, signal, agent) {
        const label = request.method === 'resources/read'
            ? `resource request "${request.method}" for ${JSON.stringify(request.uri)}`
            : `resource request "${request.method}"`;
        return await this.runRequest(signal, label, agent, async (options) => {
            const listable = this.client.getServerCapabilities()?.resources !== undefined;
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
        });
    }
    /** List every prompt advertised by the server (the SDK aggregates pages). */
    async listPrompts(signal, agent) {
        return await this.runRequest(signal, 'prompt list request', agent, async (options) => {
            if (this.client.getServerCapabilities()?.prompts === undefined)
                return [];
            return (await this.client.listPrompts(undefined, options)).prompts;
        });
    }
    /** Fetch one prompt, forwarding string arguments unchanged. */
    async getPrompt(rawName, args, signal, agent) {
        return await this.runRequest(signal, `prompt ${JSON.stringify(rawName)}`, agent, options => this.client.getPrompt({ name: rawName, ...args === undefined ? {} : { arguments: args } }, options));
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
