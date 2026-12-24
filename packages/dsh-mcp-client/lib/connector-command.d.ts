/**
 * One user-facing slash command for the MCP connector. Subcommands keep the
 * command palette compact while delegating the real work to the existing
 * status, prompt, OAuth, reconnect and task handlers.
 */
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands';
export declare const MCP_CONNECTOR_COMMAND = "mcp-connector";
export interface ConnectorSubcommand {
    readonly name: string;
    /** Usage fragment after the root command, e.g. `auth <serverName>`. */
    readonly usage: string;
    readonly description: string;
    readonly handler: (invocation: CommandInvocation, args: string) => CommandResult | Promise<CommandResult>;
}
/** Build the single `/mcp-connector` command and its subcommand router. */
export declare function createConnectorCommand(subcommands: readonly ConnectorSubcommand[]): CommandDefinition;
