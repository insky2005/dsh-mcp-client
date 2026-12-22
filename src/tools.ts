/**
 * Bridge MCP `tools/list` entries to DSH tool definitions and register them
 * transactionally: either the server's whole tool set is available, or none
 * of it is.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Tool } from '@modelcontextprotocol/client'
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import { describeError } from './errors.js'
import { publicToolName } from './naming.js'
import type { McpConnection } from './connection.js'

/** Raised when a tool name cannot be registered (typically a foreign collision). */
export class ToolConflictError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ToolConflictError'
  }
}

/** Inputs for turning one server's `tools/list` result into DSH definitions. */
export interface ToolBridgeOptions {
  serverName: string
  tools: readonly Tool[]
  connection: Pick<McpConnection, 'callTool'>
}

/**
 * Build one DSH definition per upstream tool, using the shared MCP result
 * projection (`createMcpToolDefinition`) but a connection we own.
 */
export function buildToolDefinitions(ctx: Context, options: ToolBridgeOptions): ToolDefinition[] {
  const { serverName, tools, connection } = options
  const seen = new Map<string, string>()
  const definitions: ToolDefinition[] = []

  for (const tool of tools) {
    const name = publicToolName(serverName, tool.name)
    const previous = seen.get(name)
    if (previous !== undefined) {
      throw new Error(
        `mcp-client(${serverName}): tools "${previous}" and "${tool.name}" both map to public tool name "${name}"`,
      )
    }
    seen.set(name, tool.name)

    definitions.push(createMcpToolDefinition(ctx, {
      name,
      rawName: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema as unknown as Record<string, unknown>,
      outputSchema: tool.outputSchema,
      taskRequired: tool.execution?.taskSupport === 'required',
      call: (args: Record<string, unknown>, execution: ToolExecution) =>
        connection.callTool(tool.name, args, execution.signal, execution.agent),
    }))
  }

  return definitions
}

/**
 * Register every definition under ctx.tools; on any failure dispose exactly
 * what this call registered and throw {@link ToolConflictError}.
 * @returns a single idempotent disposer that removes the whole set.
 */
export function registerToolDefinitions(ctx: Context, definitions: readonly ToolDefinition[]): () => void {
  const disposers: Array<() => void> = []

  try {
    for (const definition of definitions) {
      // Give a readable message before the registry's own duplicate error.
      const existing = ctx.tools.get(definition.name)
      if (existing !== undefined) {
        throw new Error(`tool "${definition.name}" is already registered`)
      }
      disposers.push(ctx.tools.register(definition))
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // Best-effort rollback; the original registration failure is reported.
      }
    }
    throw new ToolConflictError(describeError(error), { cause: error })
  }

  let active = true
  return () => {
    if (!active) return
    active = false
    for (const dispose of disposers.reverse()) dispose()
  }
}
