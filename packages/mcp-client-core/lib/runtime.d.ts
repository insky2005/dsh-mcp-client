import type { Tool } from '@modelcontextprotocol/client';
import type { McpServerConfig, McpServerSnapshot } from './config.js';
import type { ConnectionState } from './connection-state.js';
import { McpSession, type McpSessionClientInfo, type McpSessionOptions, type RequestContext } from './session.js';
export interface McpRuntimeEvent {
    type: 'tools-changed' | 'warning' | 'started' | 'stopped';
    serverName?: string;
    tools?: Tool[];
    message?: string;
}
export interface McpClientOptions {
    /** Valid serverName -> neutral, fully-defaulted MCP server config. */
    servers: Record<string, McpServerConfig>;
    /** Identity sent in the MCP initialize handshake. */
    clientInfo?: McpSessionClientInfo;
    /** Re-resolve a server snapshot before every connection attempt (for credential sources). */
    resolveConfig?: (name: string, config: McpServerConfig, signal: AbortSignal, secrets: {
        remember(value: string | undefined): void;
    }) => Promise<McpServerConfig | McpServerSnapshot>;
    /** Optional host capabilities (elicitation, durable tasks, OAuth) per server. */
    sessionOptions?: (name: string, config: McpServerConfig) => Pick<McpSessionOptions, 'elicit' | 'taskStore' | 'oauth' | 'openAuthorizationUrl' | 'onWarning' | 'events' | 'clientInfo'> | undefined;
    /** Runtime-level observer for the minimal standalone embedding. */
    onEvent?: (event: McpRuntimeEvent) => void;
}
/**
 * Embeddable MCP client runtime. It owns many Core sessions, their timers and
 * lifecycle, and can start without any host or plugin framework service. It is not an LLM or
 * an agent loop: hosts decide how to expose tools and conversations.
 */
export declare class McpClient {
    private readonly options;
    readonly sessions: Map<string, McpSession>;
    private readonly toolsByServer;
    private readonly listeners;
    private started;
    constructor(options: McpClientOptions);
    /** Model-facing tools currently known for one server (including on reconnect). */
    listTools(serverName: string): readonly Tool[];
    /** Latest protocol connection state for one server. */
    getStatus(serverName: string): ConnectionState | undefined;
    getSession(serverName: string): McpSession | undefined;
    subscribe(listener: (event: McpRuntimeEvent) => void): () => void;
    private emit;
    /** Create all sessions and start connecting. Initial failures enter Core's retry loop. */
    start(): Promise<void>;
    private rememberTools;
    private session;
    /** Call an upstream tool by its raw MCP name, not a host's public name. */
    callTool(serverName: string, rawName: string, args?: Record<string, unknown>, signal?: AbortSignal, context?: RequestContext): Promise<unknown>;
    listResources(serverName: string, signal?: AbortSignal, context?: RequestContext): Promise<{
        uri: string;
        name: string;
        description?: string | undefined;
        mimeType?: string | undefined;
        size?: number | undefined;
        annotations?: {
            audience?: ("user" | "assistant")[] | undefined;
            priority?: number | undefined;
            lastModified?: string | undefined;
        } | undefined;
        _meta?: {
            [x: string]: unknown;
        } | undefined;
        icons?: {
            src: string;
            mimeType?: string | undefined;
            sizes?: string[] | undefined;
            theme?: "light" | "dark" | undefined;
        }[] | undefined;
        title?: string | undefined;
    }[]>;
    listResourceTemplates(serverName: string, signal?: AbortSignal, context?: RequestContext): Promise<{
        uriTemplate: string;
        name: string;
        description?: string | undefined;
        mimeType?: string | undefined;
        annotations?: {
            audience?: ("user" | "assistant")[] | undefined;
            priority?: number | undefined;
            lastModified?: string | undefined;
        } | undefined;
        _meta?: {
            [x: string]: unknown;
        } | undefined;
        icons?: {
            src: string;
            mimeType?: string | undefined;
            sizes?: string[] | undefined;
            theme?: "light" | "dark" | undefined;
        }[] | undefined;
        title?: string | undefined;
    }[]>;
    listPrompts(serverName: string, signal?: AbortSignal, context?: RequestContext): Promise<{
        name: string;
        description?: string | undefined;
        arguments?: {
            name: string;
            description?: string | undefined;
            required?: boolean | undefined;
        }[] | undefined;
        _meta?: {
            [x: string]: unknown;
        } | undefined;
        icons?: {
            src: string;
            mimeType?: string | undefined;
            sizes?: string[] | undefined;
            theme?: "light" | "dark" | undefined;
        }[] | undefined;
        title?: string | undefined;
    }[]>;
    getPrompt(serverName: string, rawName: string, args?: Record<string, string>, signal?: AbortSignal, context?: RequestContext): Promise<{
        [x: string]: unknown;
        messages: {
            role: "user" | "assistant";
            content: {
                type: "text";
                text: string;
                annotations?: {
                    audience?: ("user" | "assistant")[] | undefined;
                    priority?: number | undefined;
                    lastModified?: string | undefined;
                } | undefined;
                _meta?: {
                    [x: string]: unknown;
                } | undefined;
            } | {
                type: "image";
                data: string;
                mimeType: string;
                annotations?: {
                    audience?: ("user" | "assistant")[] | undefined;
                    priority?: number | undefined;
                    lastModified?: string | undefined;
                } | undefined;
                _meta?: {
                    [x: string]: unknown;
                } | undefined;
            } | {
                type: "audio";
                data: string;
                mimeType: string;
                annotations?: {
                    audience?: ("user" | "assistant")[] | undefined;
                    priority?: number | undefined;
                    lastModified?: string | undefined;
                } | undefined;
                _meta?: {
                    [x: string]: unknown;
                } | undefined;
            } | {
                uri: string;
                name: string;
                type: "resource_link";
                description?: string | undefined;
                mimeType?: string | undefined;
                size?: number | undefined;
                annotations?: {
                    audience?: ("user" | "assistant")[] | undefined;
                    priority?: number | undefined;
                    lastModified?: string | undefined;
                } | undefined;
                _meta?: {
                    [x: string]: unknown;
                } | undefined;
                icons?: {
                    src: string;
                    mimeType?: string | undefined;
                    sizes?: string[] | undefined;
                    theme?: "light" | "dark" | undefined;
                }[] | undefined;
                title?: string | undefined;
            } | {
                type: "resource";
                resource: {
                    uri: string;
                    text: string;
                    mimeType?: string | undefined;
                    _meta?: {
                        [x: string]: unknown;
                    } | undefined;
                } | {
                    uri: string;
                    blob: string;
                    mimeType?: string | undefined;
                    _meta?: {
                        [x: string]: unknown;
                    } | undefined;
                };
                annotations?: {
                    audience?: ("user" | "assistant")[] | undefined;
                    priority?: number | undefined;
                    lastModified?: string | undefined;
                } | undefined;
                _meta?: {
                    [x: string]: unknown;
                } | undefined;
            };
        }[];
        _meta?: {
            [x: string]: unknown;
            "io.modelcontextprotocol/serverInfo"?: {
                version: string;
                name: string;
                websiteUrl?: string | undefined;
                description?: string | undefined;
                icons?: {
                    src: string;
                    mimeType?: string | undefined;
                    sizes?: string[] | undefined;
                    theme?: "light" | "dark" | undefined;
                }[] | undefined;
                title?: string | undefined;
            } | undefined;
        } | undefined;
        description?: string | undefined;
    }>;
    /** Stop all sessions and release every timer and transport. */
    stop(): Promise<void>;
}
/** Create a directly runnable, host-neutral MCP client runtime. */
export declare function createMcpClient(options: McpClientOptions): McpClient;
