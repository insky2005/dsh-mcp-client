/**
 * Validation and defaults for the plugin's `config.servers` map.
 *
 * The Schemastery schema gives the loader proper field paths and defaults;
 * the final transform adds the cross-field rules Schemastery cannot express:
 * unknown keys, server-name collisions modulo case/`-`/`_`, and URL validity.
 */
import z from '@deepseek-ai/schemastery';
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
    command: string;
    args: string[];
    env: Record<string, string>;
    cwd?: string;
    toolCallTimeoutMs: number;
    elicitationTimeoutMs: number;
    elicitationQuestionTimeoutMs: number;
}
/** One Streamable HTTP server entry, after defaults are applied. */
export interface StreamableHttpServerConfig {
    transport: 'streamable-http';
    url: string;
    headers: Record<string, string>;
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
