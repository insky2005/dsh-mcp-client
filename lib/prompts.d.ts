/**
 * `/mcp-connector prompt <server> <prompt> [JSON arguments]`.
 *
 * MCP prompts are user-triggered conversation templates, so they are never
 * registered as model tools. The command fetches one through the connection
 * that owns the server and queues the rendered result as a normal user message
 * through `agent.followup(...)`. The source metadata keeps the server and
 * prompt identity durable and makes clear that the content is untrusted
 * server-provided material, not a system instruction.
 */
import type { CommandDefinition } from '@deepseek-ai/dsh-commands';
import { type ContentBlock } from '@deepseek-ai/dsh-llm';
import type { GetPromptResult } from '@modelcontextprotocol/client';
import type { McpConnection } from './connection.js';
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        /** A prompt returned by an external MCP server and queued by `/mcp-connector prompt`. */
        'mcp-prompt': {
            kind: 'mcp-prompt';
            server: string;
            prompt: string;
            arguments?: Record<string, string>;
        };
    }
}
/** Text shown when the command is called without usable arguments. */
export declare const PROMPT_USAGE = "Usage: /mcp-connector prompt <server> <prompt> [JSON arguments]";
export interface PromptCommandOptions {
    serverNames: readonly string[];
    getConnection(serverName: string): McpConnection | undefined;
}
/**
 * Render the result of `prompts/get` as the text content of one DSH user
 * message. Every MCP message's role is kept as a visible label.
 */
export declare function renderPromptMessages(serverName: string, promptName: string, result: GetPromptResult): ContentBlock[];
/** Build the `/mcp-connector prompt` slash command definition. */
export declare function createPromptCommand(options: PromptCommandOptions): CommandDefinition;
