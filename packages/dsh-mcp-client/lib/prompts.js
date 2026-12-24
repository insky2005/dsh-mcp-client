import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { describeError } from './errors.js';
/** Text shown when the command is called without usable arguments. */
export const PROMPT_USAGE = 'Usage: /mcp-connector prompt <server> <prompt> [JSON arguments]';
function parsePromptInput(rawInput) {
    const trimmed = rawInput.trim();
    if (trimmed.length === 0)
        return undefined;
    const match = /^(\S+)(?:\s+(\S+))?(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (match === null)
        return undefined;
    return {
        server: match[1],
        ...match[2] === undefined ? {} : { prompt: match[2] },
        ...match[3] === undefined ? {} : { arguments: match[3] },
    };
}
function parsePromptArguments(raw) {
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (error) {
        throw new Error(`invalid JSON arguments: ${describeError(error)}`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('prompt arguments must be a JSON object whose values are strings');
    }
    const result = {};
    for (const [key, value] of Object.entries(parsed)) {
        if (typeof value !== 'string') {
            throw new Error(`prompt argument ${JSON.stringify(key)} must be a string`);
        }
        result[key] = value;
    }
    return result;
}
function formatPromptList(serverName, prompts) {
    if (prompts.length === 0)
        return `MCP server "${serverName}" has no prompts.`;
    const lines = [`MCP prompts on server "${serverName}":`];
    for (const prompt of prompts) {
        const args = prompt.arguments
            ?.map(argument => `${argument.name}${argument.required === true ? ' (required)' : ''}`)
            .join(', ');
        lines.push(`- ${prompt.name}${prompt.description === undefined ? '' : ` — ${prompt.description}`}`
            + (args === undefined || args.length === 0 ? '' : ` [arguments: ${args}]`));
    }
    return lines.join('\n');
}
function renderPromptContent(content) {
    switch (content.type) {
        case 'text':
            return content.text;
        case 'image':
            return `[image content not attached: ${content.mimeType}, ${content.data.length} base64 characters]`;
        case 'audio':
            return `[audio content not attached: ${content.mimeType}, ${content.data.length} base64 characters]`;
        case 'resource_link':
            return `[resource link: ${content.name} <${content.uri}>`
                + `${content.mimeType === undefined ? '' : `, ${content.mimeType}`}`
                + `${content.description === undefined ? '' : ` — ${content.description}`}]`;
        case 'resource': {
            const resource = content.resource;
            if ('text' in resource) {
                return `[embedded resource ${resource.uri}]\n${resource.text}`;
            }
            return `[embedded binary resource ${resource.uri}: ${resource.blob.length} base64 characters]`;
        }
        default: {
            const unsupported = content;
            return `[unsupported prompt content: ${JSON.stringify(unsupported)}]`;
        }
    }
}
/**
 * Render the result of `prompts/get` as the text content of one DSH user
 * message. Every MCP message's role is kept as a visible label.
 */
export function renderPromptMessages(serverName, promptName, result) {
    const header = `MCP prompt ${JSON.stringify(promptName)} from server ${JSON.stringify(serverName)}`
        + `${result.description === undefined ? '' : `\n${result.description}`}`;
    const messages = result.messages.map(message => `[${message.role}]\n${renderPromptContent(message.content)}`);
    return [{ type: 'text', text: [header, ...messages].join('\n\n') }];
}
function errorResult(text) {
    return { kind: 'error', text };
}
/** Build the `/mcp-connector prompt` slash command definition. */
export function createPromptCommand(options) {
    const { serverNames, getConnection } = options;
    return {
        name: 'prompt',
        description: 'Load a prompt from an MCP server into the conversation.',
        input: { hint: '<server> <prompt> [JSON arguments]' },
        async handler(invocation) {
            const input = parsePromptInput(invocation.rawInput);
            if (input === undefined) {
                return errorResult(`${PROMPT_USAGE}. Run /mcp-connector prompt <server> to list that server's prompts.`);
            }
            const connection = getConnection(input.server);
            if (connection === undefined) {
                const configured = serverNames.length === 0 ? 'none' : serverNames.join(', ');
                return errorResult(`MCP server "${input.server}" is not available. Configured servers: ${configured}. Run /mcp-connector status for details.`);
            }
            try {
                if (input.prompt === undefined) {
                    return { kind: 'success', text: formatPromptList(input.server, await connection.listPrompts(invocation.signal, invocation.agent)) };
                }
                let args;
                if (input.arguments !== undefined) {
                    try {
                        args = parsePromptArguments(input.arguments);
                    }
                    catch (error) {
                        return { kind: 'error', text: `${describeError(error)}\n${PROMPT_USAGE}` };
                    }
                }
                const result = await connection.getPrompt(input.prompt, args, invocation.signal, invocation.agent);
                const message = createUserMessage({
                    content: renderPromptMessages(input.server, input.prompt, result),
                    source: {
                        kind: 'mcp-prompt',
                        server: input.server,
                        prompt: input.prompt,
                        ...args === undefined ? {} : { arguments: args },
                    },
                });
                invocation.agent.followup(message);
                return {
                    kind: 'success',
                    text: `Queued MCP prompt "${input.prompt}" from server "${input.server}" `
                        + `(${result.messages.length} message${result.messages.length === 1 ? '' : 's'}).`,
                };
            }
            catch (error) {
                return errorResult(describeError(error));
            }
        },
    };
}
