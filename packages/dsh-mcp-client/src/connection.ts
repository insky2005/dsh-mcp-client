/**
 * DSH-facing compatibility and wiring for one MCP server session.
 * Protocol and lifecycle live in @insky2005/mcp-client-core; this class only
 * maps DSH config, credentials, resource execution and client identity.
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { McpResourceProvider } from '@deepseek-ai/dsh-mcp-resources'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { ElicitRequest, ElicitResult, Tool } from '@modelcontextprotocol/client'
import {
  McpSession,
  type ElicitationContext,
  type McpOAuth,
  type McpSessionClientInfo,
  type McpSessionEvents,
  type McpSessionOptions,
} from '@insky2005/mcp-client-core'
import type { ServerConfig } from './config.js'
import { resolveServerConfig, type CredentialResolver, type SecretRedactor } from './templates.js'
import { openExternalUrl } from './url-open.js'
import { CLIENT_NAME, CLIENT_VERSION } from './version.js'

export { OAuthAuthorizationRequiredError, createTransport } from '@insky2005/mcp-client-core'
export type { ElicitationContext, McpResourceRequest, McpResourceProvider } from '@insky2005/mcp-client-core'

/** DSH-specific options around the host-neutral core session. */
export interface McpConnectionOptions {
  elicit?: (
    request: ElicitRequest,
    signal: AbortSignal,
    agent: Agent | undefined,
    context: ElicitationContext,
  ) => Promise<ElicitResult>
  listChanged?: McpSessionOptions['listChanged']
  taskStore?: McpSessionOptions['taskStore']
  onWarning?: (message: string) => void
  /** Resolves DSH credential templates on every new connection attempt. */
  credentials?: CredentialResolver
  /** The DSH adapter owns the browser opener and OAuth callback binding. */
  oauth?: McpOAuth
  onReconnected?: (tools: Tool[]) => void
  openAuthorizationUrl?: (url: string) => Promise<void>
  clientInfo?: McpSessionClientInfo
  events?: McpSessionEvents
}

/** The DSH adapter's connection object. All protocol methods come from Core. */
export class McpConnection extends McpSession {
  /** Provider shape expected by `ctx.mcpResources`. */
  readonly dshResources: McpResourceProvider

  constructor(name: string, config: ServerConfig, options: McpConnectionOptions = {}) {
    const elicit = options.elicit === undefined
      ? undefined
      : (request: ElicitRequest, signal: AbortSignal, context: { id: string } | undefined, elicitation: ElicitationContext) =>
          options.elicit!(request, signal, context as Agent | undefined, elicitation)
    const resolveConfig: McpSessionOptions['resolveConfig'] = async (signal, secrets) => {
      const resolved = await resolveServerConfig(
        config, name, options.credentials, secrets as unknown as SecretRedactor, signal,
      )
      if (resolved.transport !== 'stdio') return resolved
      return { ...resolved, env: { ...scrubbedParentEnv(), ...resolved.env } }
    }
    super(name, config, {
      ...elicit === undefined ? {} : { elicit },
      ...options.listChanged === undefined ? {} : { listChanged: options.listChanged },
      ...options.taskStore === undefined ? {} : { taskStore: options.taskStore },
      ...options.onWarning === undefined ? {} : { onWarning: options.onWarning },
      ...options.oauth === undefined ? {} : { oauth: options.oauth },
      ...options.onReconnected === undefined ? {} : { onReconnected: options.onReconnected },
      openAuthorizationUrl: options.openAuthorizationUrl ?? openExternalUrl,
      authorizationRequiredHint: serverName => `OAuth authorization is required — run /mcp-connector auth ${serverName}`,
      ...options.events === undefined ? {} : { events: options.events },
      resolveConfig,
      clientInfo: options.clientInfo ?? { name: CLIENT_NAME, version: CLIENT_VERSION },
    })
    this.dshResources = {
      request: async (request, exec) => await this.resources.request(request, {
        signal: exec.signal,
        ...exec.agent === undefined ? {} : { context: exec.agent },
      }) as Awaited<ReturnType<McpResourceProvider['request']>>,
    }
  }
}
