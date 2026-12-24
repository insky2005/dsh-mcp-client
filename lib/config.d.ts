/**
 * Validation and defaults for the plugin's `config.servers` map.
 *
 * The Schemastery schema gives the loader proper field paths and defaults;
 * the final transform adds the cross-field rules Schemastery cannot express:
 * unknown keys, server-name collisions modulo case/`-`/`_`, and URL validity.
 */
import z from '@deepseek-ai/schemastery';
/** Largest delay Node's timers accept without overflowing to 1 ms. */
export declare const MAX_TIMER_DELAY_MS = 2147483647;
/** Defaults for one server's automatic reconnect policy. */
export declare const DEFAULT_RECONNECT_CONFIG: Readonly<{
    enabled: true;
    initialDelayMs: 500;
    maxDelayMs: 30000;
    maxAttempts: 10;
}>;
/** Bounded exponential-backoff policy for a lost MCP connection. */
export interface ReconnectConfig {
    enabled: boolean;
    initialDelayMs: number;
    maxDelayMs: number;
    maxAttempts: number;
}
/** OAuth client settings for a Streamable HTTP server. */
export interface McpOAuthConfig {
    /** Pre-registered public client id; omitted means dynamic client registration. */
    clientId?: string;
    /** Requested scope; omitted lets the authorization server challenge choose. */
    scope?: string;
    /** Deadline for one authorization-server/token request. */
    requestTimeoutMs: number;
    /** Deadline for the browser callback and token exchange as a whole. */
    authorizationTimeoutMs: number;
}
/** Valid `serverName`, matching the built-in MCP client's limit. */
export declare const SERVER_NAME_PATTERN: RegExp;
/** Default timeout for one MCP request. */
export declare const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60000;
/** Minimum wall-clock budget for one elicitation question batch. */
export declare const DEFAULT_ELICITATION_TIMEOUT_MS = 300000;
/** Per-question allowance used to grow the elicitation budget for large forms. */
export declare const DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS = 60000;
/** One stdio server entry, after defaults are applied. */
export interface StdioServerConfig {
    transport: 'stdio';
    /** Whether this server should connect at all; false pauses it without deleting its config. */
    enabled: boolean;
    /** Raw MCP tool names excluded from registration on this server. */
    disabledTools: string[];
    command: string;
    args: string[];
    env: Record<string, string>;
    cwd?: string;
    reconnect: ReconnectConfig;
    toolCallTimeoutMs: number;
    elicitationTimeoutMs: number;
    elicitationQuestionTimeoutMs: number;
}
/** One Streamable HTTP server entry, after defaults are applied. */
export interface StreamableHttpServerConfig {
    transport: 'streamable-http';
    /** Whether this server should connect at all; false pauses it without deleting its config. */
    enabled: boolean;
    /** Raw MCP tool names excluded from registration on this server. */
    disabledTools: string[];
    url: string;
    headers: Record<string, string>;
    oauth?: McpOAuthConfig;
    reconnect: ReconnectConfig;
    toolCallTimeoutMs: number;
    elicitationTimeoutMs: number;
    elicitationQuestionTimeoutMs: number;
}
/** Configuration of one MCP server. */
export type ServerConfig = StdioServerConfig | StreamableHttpServerConfig;
/** Plugin configuration. `servers` is keyed by `serverName`. */
export interface Config {
    servers: Record<string, ServerConfig>;
}
/**
 * Apply the cross-field rules that the Schemastery shape cannot express.
 * Exported for direct tests of the validation layer.
 */
export declare function validateConfigShape(input: Config): Config;
/** Validated, defaulted plugin config; also the `Config` schema Cordis consumes. */
export declare const Config: z<Config, Config>;
export type ConfigInput = Config;
