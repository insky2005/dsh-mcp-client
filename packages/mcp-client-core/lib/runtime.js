import { describeError } from './errors.js';
import { McpSession, } from './session.js';
/**
 * Embeddable MCP client runtime. It owns many Core sessions, their timers and
 * lifecycle, and can start without any host or plugin framework service. It is not an LLM or
 * an agent loop: hosts decide how to expose tools and conversations.
 */
export class McpClient {
    options;
    sessions = new Map();
    toolsByServer = new Map();
    listeners = new Set();
    started = false;
    constructor(options) {
        this.options = options;
        for (const name of Object.keys(options.servers)) {
            if (name === '')
                throw new Error('MCP server name must not be empty');
        }
    }
    /** Model-facing tools currently known for one server (including on reconnect). */
    listTools(serverName) {
        return this.toolsByServer.get(serverName) ?? [];
    }
    /** Latest protocol connection state for one server. */
    getStatus(serverName) {
        return this.sessions.get(serverName)?.status;
    }
    getSession(serverName) {
        return this.sessions.get(serverName);
    }
    subscribe(listener) {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }
    emit(event) {
        for (const listener of [...this.listeners]) {
            try {
                listener(event);
            }
            catch (error) {
                this.options.onEvent?.({ type: 'warning', message: `event listener failed: ${describeError(error)}` });
            }
        }
        this.options.onEvent?.(event);
    }
    /** Create all sessions and start connecting. Initial failures enter Core's retry loop. */
    async start() {
        if (this.started)
            return;
        this.started = true;
        await Promise.all(Object.entries(this.options.servers).map(async ([name, config]) => {
            const provided = this.options.sessionOptions?.(name, config);
            const events = provided?.events ?? {};
            const mergedEvents = {
                ...events,
                onReconnected: (tools) => {
                    this.rememberTools(name, tools);
                    events.onReconnected?.(tools);
                },
            };
            const sessionOptions = {
                ...provided,
                ...provided?.clientInfo === undefined && this.options.clientInfo !== undefined ? { clientInfo: this.options.clientInfo } : {},
                events: mergedEvents,
                listChanged: {
                    tools: { onChanged: (error, tools) => {
                            if (error !== null) {
                                this.emit({ type: 'warning', serverName: name, message: describeError(error) });
                                return;
                            }
                            if (tools !== null)
                                this.rememberTools(name, tools);
                        } },
                    prompts: { onChanged: (error) => {
                            if (error !== null)
                                this.emit({ type: 'warning', serverName: name, message: describeError(error) });
                        } },
                    resources: { onChanged: (error) => {
                            if (error !== null)
                                this.emit({ type: 'warning', serverName: name, message: describeError(error) });
                        } },
                },
            };
            if (this.options.resolveConfig !== undefined) {
                const resolve = this.options.resolveConfig;
                sessionOptions.resolveConfig = (signal, secrets) => resolve(name, config, signal, secrets);
            }
            const session = new McpSession(name, config, sessionOptions);
            this.sessions.set(name, session);
            const tools = await session.connect();
            this.rememberTools(name, tools);
        }));
        this.emit({ type: 'started' });
    }
    rememberTools(serverName, tools) {
        this.toolsByServer.set(serverName, tools);
        this.emit({ type: 'tools-changed', serverName, tools });
    }
    session(serverName) {
        const session = this.sessions.get(serverName);
        if (session === undefined)
            throw new Error(`MCP server ${JSON.stringify(serverName)} is not configured`);
        return session;
    }
    /** Call an upstream tool by its raw MCP name, not a host's public name. */
    async callTool(serverName, rawName, args = {}, signal, context) {
        return await this.session(serverName).callTool(rawName, args, signal ?? new AbortController().signal, context);
    }
    async listResources(serverName, signal, context) {
        return await this.session(serverName).listResources(signal ?? new AbortController().signal, context);
    }
    async listResourceTemplates(serverName, signal, context) {
        return await this.session(serverName).listResourceTemplates(signal ?? new AbortController().signal, context);
    }
    async listPrompts(serverName, signal, context) {
        return await this.session(serverName).listPrompts(signal ?? new AbortController().signal, context);
    }
    async getPrompt(serverName, rawName, args, signal, context) {
        return await this.session(serverName).getPrompt(rawName, args, signal ?? new AbortController().signal, context);
    }
    /** Stop all sessions and release every timer and transport. */
    async stop() {
        if (!this.started)
            return;
        this.started = false;
        await Promise.all([...this.sessions.values()].map(async (session) => {
            try {
                await session.dispose();
            }
            catch (error) {
                this.emit({ type: 'warning', message: describeError(error) });
            }
        }));
        this.sessions.clear();
        this.toolsByServer.clear();
        this.emit({ type: 'stopped' });
    }
}
/** Create a directly runnable, host-neutral MCP client runtime. */
export function createMcpClient(options) {
    return new McpClient(options);
}
