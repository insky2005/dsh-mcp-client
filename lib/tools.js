import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client';
import { describeError } from './errors.js';
import { publicToolName } from './naming.js';
/** Raised when a tool name cannot be registered (typically a foreign collision). */
export class ToolConflictError extends Error {
    constructor(message, options) {
        super(message, options);
        this.name = 'ToolConflictError';
    }
}
/**
 * Build one DSH definition per upstream tool, using the shared MCP result
 * projection (`createMcpToolDefinition`) but a connection we own.
 */
export function buildToolDefinitions(ctx, options) {
    const { serverName, tools, connection } = options;
    const seen = new Map();
    const definitions = [];
    for (const tool of tools) {
        const name = publicToolName(serverName, tool.name);
        const previous = seen.get(name);
        if (previous !== undefined) {
            throw new Error(`mcp-client(${serverName}): tools "${previous}" and "${tool.name}" both map to public tool name "${name}"`);
        }
        seen.set(name, tool.name);
        definitions.push(createMcpToolDefinition(ctx, {
            name,
            rawName: tool.name,
            description: tool.description ?? '',
            inputSchema: tool.inputSchema,
            outputSchema: tool.outputSchema,
            taskRequired: tool.execution?.taskSupport === 'required',
            call: (args, execution) => connection.callTool(tool.name, args, execution.signal, execution.agent),
        }));
    }
    return definitions;
}
/**
 * Register every definition under ctx.tools; on any failure dispose exactly
 * what this call registered and throw {@link ToolConflictError}.
 * @returns a single idempotent disposer that removes the whole set.
 */
export function registerToolDefinitions(ctx, definitions) {
    const disposers = [];
    try {
        for (const definition of definitions) {
            // Give a readable message before the registry's own duplicate error.
            const existing = ctx.tools.get(definition.name);
            if (existing !== undefined) {
                throw new Error(`tool "${definition.name}" is already registered`);
            }
            disposers.push(ctx.tools.register(definition));
        }
    }
    catch (error) {
        for (const dispose of disposers.reverse()) {
            try {
                dispose();
            }
            catch {
                // Best-effort rollback; the original registration failure is reported.
            }
        }
        throw new ToolConflictError(describeError(error), { cause: error });
    }
    let active = true;
    return () => {
        if (!active)
            return;
        active = false;
        for (const dispose of disposers.reverse())
            dispose();
    };
}
