export const MCP_CONNECTOR_COMMAND = 'mcp-connector';
function renderHelp(subcommands) {
    const width = Math.max(...subcommands.map(command => command.usage.length), 'help'.length);
    const lines = subcommands.map(command => `  ${command.usage.padEnd(width)}  ${command.description}`);
    lines.push(`  ${'help'.padEnd(width)}  Show this help.`);
    return [
        `Usage: /${MCP_CONNECTOR_COMMAND} <subcommand> [...args]`,
        '',
        'Subcommands:',
        ...lines,
    ].join('\n');
}
/** Build the single `/mcp-connector` command and its subcommand router. */
export function createConnectorCommand(subcommands) {
    const help = renderHelp(subcommands);
    return {
        name: MCP_CONNECTOR_COMMAND,
        description: 'Inspect and control MCP Connector: status, prompts, OAuth, reconnect, and tasks.',
        input: { hint: '<subcommand> [...args]' },
        async handler(invocation) {
            const match = /^\s*(\S+)(?:\s+([\s\S]*))?$/.exec(invocation.rawInput);
            if (match === null)
                return { kind: 'success', text: help };
            const requested = match[1];
            const name = requested.toLowerCase();
            if (name === 'help' || name === '?' || name === '-h' || name === '--help') {
                return { kind: 'success', text: help };
            }
            const subcommand = subcommands.find(command => command.name === name);
            if (subcommand === undefined) {
                return { kind: 'error', text: `Unknown subcommand ${JSON.stringify(requested)}.\n\n${help}` };
            }
            return await subcommand.handler(invocation, (match[2] ?? '').trimStart());
        },
    };
}
