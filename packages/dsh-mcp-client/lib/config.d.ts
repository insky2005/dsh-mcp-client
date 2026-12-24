/**
 * Validation and defaults for the plugin's `config.servers` map.
 *
 * The Schemastery schema gives the loader proper field paths and defaults;
 * the final transform adds the cross-field rules Schemastery cannot express:
 * unknown keys, server-name collisions modulo case/`-`/`_`, and URL validity.
 */
import z from '@deepseek-ai/schemastery';
import { DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS, DEFAULT_ELICITATION_TIMEOUT_MS, DEFAULT_RECONNECT_CONFIG, DEFAULT_TOOL_CALL_TIMEOUT_MS, MAX_TIMER_DELAY_MS, type StdioServerConfig as CoreStdioServerConfig, type StreamableHttpServerConfig as CoreStreamableHttpServerConfig } from '@insky2005/mcp-client-core';
export { DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS, DEFAULT_ELICITATION_TIMEOUT_MS, DEFAULT_RECONNECT_CONFIG, DEFAULT_TOOL_CALL_TIMEOUT_MS, MAX_TIMER_DELAY_MS, };
export type { McpOAuthConfig, ReconnectConfig } from '@insky2005/mcp-client-core';
/** Valid `serverName`, matching the built-in MCP client's limit. */
export declare const SERVER_NAME_PATTERN: RegExp;
/** DSH extension fields over the host-neutral core config. */
export interface StdioServerConfig extends CoreStdioServerConfig {
    /** Whether this server should connect at all; false pauses it without deleting its config. */
    enabled: boolean;
    /** Raw MCP tool names excluded from registration on this server. */
    disabledTools: string[];
}
export interface StreamableHttpServerConfig extends CoreStreamableHttpServerConfig {
    enabled: boolean;
    disabledTools: string[];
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
