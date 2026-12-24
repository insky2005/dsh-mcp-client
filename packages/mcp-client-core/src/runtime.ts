import type { Tool } from '@modelcontextprotocol/client'
import type { McpServerConfig, McpServerSnapshot, McpServerSpecProvider } from './config.js'
import type { ConnectionState } from './connection-state.js'
import { describeError } from './errors.js'
import {
  McpSession,
  type McpSessionClientInfo,
  type McpSessionEvents,
  type McpSessionOptions,
  type RequestContext,
} from './session.js'

export interface McpRuntimeEvent {
  type: 'tools-changed' | 'warning' | 'started' | 'stopped'
  serverName?: string
  tools?: Tool[]
  message?: string
}

export interface McpClientOptions {
  /** Valid serverName -> neutral, fully-defaulted MCP server config. */
  servers: Record<string, McpServerConfig>
  /** Identity sent in the MCP initialize handshake. */
  clientInfo?: McpSessionClientInfo
  /** Re-resolve a server snapshot before every connection attempt (for credential sources). */
  resolveConfig?: (name: string, config: McpServerConfig, signal: AbortSignal, secrets: { remember(value: string | undefined): void }) => Promise<McpServerConfig | McpServerSnapshot>
  /** Optional host capabilities (elicitation, durable tasks, OAuth) per server. */
  sessionOptions?: (name: string, config: McpServerConfig) => Pick<McpSessionOptions,
    'elicit' | 'taskStore' | 'oauth' | 'openAuthorizationUrl' | 'onWarning' | 'events' | 'clientInfo'
  > | undefined
  /** Runtime-level observer for the minimal standalone embedding. */
  onEvent?: (event: McpRuntimeEvent) => void
}

/**
 * Embeddable MCP client runtime. It owns many Core sessions, their timers and
 * lifecycle, and can start without any host or plugin framework service. It is not an LLM or
 * an agent loop: hosts decide how to expose tools and conversations.
 */
export class McpClient {
  readonly sessions = new Map<string, McpSession>()
  private readonly toolsByServer = new Map<string, Tool[]>()
  private readonly listeners = new Set<(event: McpRuntimeEvent) => void>()
  private started = false

  constructor(private readonly options: McpClientOptions) {
    for (const name of Object.keys(options.servers)) {
      if (name === '') throw new Error('MCP server name must not be empty')
    }
  }

  /** Model-facing tools currently known for one server (including on reconnect). */
  listTools(serverName: string): readonly Tool[] {
    return this.toolsByServer.get(serverName) ?? []
  }

  /** Latest protocol connection state for one server. */
  getStatus(serverName: string): ConnectionState | undefined {
    return this.sessions.get(serverName)?.status
  }

  getSession(serverName: string): McpSession | undefined {
    return this.sessions.get(serverName)
  }

  subscribe(listener: (event: McpRuntimeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(event: McpRuntimeEvent): void {
    for (const listener of [...this.listeners]) {
      try { listener(event) } catch (error) {
        this.options.onEvent?.({ type: 'warning', message: `event listener failed: ${describeError(error)}` })
      }
    }
    this.options.onEvent?.(event)
  }

  /** Create all sessions and start connecting. Initial failures enter Core's retry loop. */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    await Promise.all(Object.entries(this.options.servers).map(async ([name, config]) => {
      const provided = this.options.sessionOptions?.(name, config)
      const events = provided?.events ?? {}
      const mergedEvents: McpSessionEvents = {
        ...events,
        onReconnected: (tools) => {
          this.rememberTools(name, tools)
          events.onReconnected?.(tools)
        },
      }
      const sessionOptions: McpSessionOptions = {
        ...provided,
        ...provided?.clientInfo === undefined && this.options.clientInfo !== undefined ? { clientInfo: this.options.clientInfo } : {},
        events: mergedEvents,
        listChanged: {
          tools: { onChanged: (error, tools) => {
            if (error !== null) {
              this.emit({ type: 'warning', serverName: name, message: describeError(error) })
              return
            }
            if (tools !== null) this.rememberTools(name, tools)
          } },
          prompts: { onChanged: (error) => {
            if (error !== null) this.emit({ type: 'warning', serverName: name, message: describeError(error) })
          } },
          resources: { onChanged: (error) => {
            if (error !== null) this.emit({ type: 'warning', serverName: name, message: describeError(error) })
          } },
        },
      }
      if (this.options.resolveConfig !== undefined) {
        const resolve = this.options.resolveConfig
        sessionOptions.resolveConfig = (signal, secrets) => resolve(name, config, signal, secrets)
      }
      const session = new McpSession(name, config, sessionOptions)
      this.sessions.set(name, session)
      const tools = await session.connect()
      this.rememberTools(name, tools)
    }))
    this.emit({ type: 'started' })
  }

  private rememberTools(serverName: string, tools: Tool[]): void {
    this.toolsByServer.set(serverName, tools)
    this.emit({ type: 'tools-changed', serverName, tools })
  }

  private session(serverName: string): McpSession {
    const session = this.sessions.get(serverName)
    if (session === undefined) throw new Error(`MCP server ${JSON.stringify(serverName)} is not configured`)
    return session
  }

  /** Call an upstream tool by its raw MCP name, not a host's public name. */
  async callTool(serverName: string, rawName: string, args: Record<string, unknown> = {}, signal?: AbortSignal, context?: RequestContext): Promise<unknown> {
    return await this.session(serverName).callTool(rawName, args, signal ?? new AbortController().signal, context)
  }

  async listResources(serverName: string, signal?: AbortSignal, context?: RequestContext) {
    return await this.session(serverName).listResources(signal ?? new AbortController().signal, context)
  }

  async listResourceTemplates(serverName: string, signal?: AbortSignal, context?: RequestContext) {
    return await this.session(serverName).listResourceTemplates(signal ?? new AbortController().signal, context)
  }

  async listPrompts(serverName: string, signal?: AbortSignal, context?: RequestContext) {
    return await this.session(serverName).listPrompts(signal ?? new AbortController().signal, context)
  }

  async getPrompt(serverName: string, rawName: string, args?: Record<string, string>, signal?: AbortSignal, context?: RequestContext) {
    return await this.session(serverName).getPrompt(rawName, args, signal ?? new AbortController().signal, context)
  }

  /** Stop all sessions and release every timer and transport. */
  async stop(): Promise<void> {
    if (!this.started) return
    this.started = false
    await Promise.all([...this.sessions.values()].map(async session => {
      try { await session.dispose() } catch (error) {
        this.emit({ type: 'warning', message: describeError(error) })
      }
    }))
    this.sessions.clear()
    this.toolsByServer.clear()
    this.emit({ type: 'stopped' })
  }
}

/** Create a directly runnable, host-neutral MCP client runtime. */
export function createMcpClient(options: McpClientOptions): McpClient {
  return new McpClient(options)
}
