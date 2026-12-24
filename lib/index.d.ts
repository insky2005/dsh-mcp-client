/**
 * Independent DSH MCP client bundle (`@insky2005/dsh-mcp-client`).
 *
 * One plugin instance reads `config.servers` and owns one official MCP SDK
 * connection per entry. It registers every discovered server tool on
 * `ctx.tools` under `mcp__<serverName>__<rawName>`, exposes `/mcp-connector status`,
 * and tears all of it down through Cordis effects.
 *
 * The bundle covers tools, resources, prompts, form/URL elicitation, list
 * changes, reconnect/manual reconnect, credential templates and OAuth, plus
 * task polling and recovery, over stdio and Streamable HTTP.
 */
import type { Context } from '@deepseek-ai/cordis';
import { Config } from './config.js';
export { Config };
export { publicToolName } from './naming.js';
export { McpConnection } from './connection.js';
export type { Config as McpClientConfig, McpOAuthConfig, ReconnectConfig, ServerConfig, StdioServerConfig, StreamableHttpServerConfig } from './config.js';
export type { ServerState, ServerStatusEntry } from './status.js';
export type { ToolBridgeOptions } from './tools.js';
export { renderPromptMessages } from './prompts.js';
/** Cordis plugin name used by loader diagnostics. */
export declare const name = "insky2005-dsh-mcp-client";
/** Services required by this plugin. `mcpManager`, `mcpResources` and `userQuestions` are looked up optionally. */
export declare const inject: string[];
/**
 * Start the plugin. OAuth/template configurations need optional services that
 * can mount after this plugin during DSH startup. Rather than reading
 * `ctx.get()` once and permanently reporting "service unavailable", schedule
 * the real setup through Cordis' optional injection callback and return; the
 * child fiber starts as soon as the required services are available, and is
 * unloaded/reloaded with them.
 */
export declare function apply(ctx: Context, config: Config): Promise<void>;
