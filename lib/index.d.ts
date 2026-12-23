/**
 * Independent DSH MCP client bundle (`@insky2005/dsh-mcp-client`).
 *
 * One plugin instance reads `config.servers` and owns one official MCP SDK
 * connection per entry. It registers every discovered server tool on
 * `ctx.tools` under `mcp__<serverName>__<rawName>`, exposes `/mcp-status`,
 * and tears all of it down through Cordis effects.
 *
 * v0.5 scope: tools + resources + prompts + form/URL elicitation + list
 * change subscriptions + `/mcp-status`, over stdio and Streamable HTTP. No
 * reconnect, OAuth, credential templates or tasks.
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
 * Connect every configured server, register its tools, and expose
 * `/mcp-status`. One server's failure or conflict is recorded in its
 * status only; it never rejects activation or affects the other servers.
 */
export declare function apply(ctx: Context, config: Config): Promise<void>;
