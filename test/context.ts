/**
 * Minimal fake Cordis context for exercising `apply()` without booting a whole
 * DSH profile. It implements exactly the ctx surface this plugin uses:
 * effect-owned cleanup, the tool registry, the command registry, logger, and
 * the optional `mcpManager` lookup and `mcpResources` provider registry.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { CommandDefinition } from '@deepseek-ai/dsh-commands'
import type { McpResourceProvider, McpResourceRequest } from '@deepseek-ai/dsh-mcp-resources'
import type { AskUserQuestionAnswer, AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import type { ToolDefinition, ToolExecution, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { UrlConsentWebServer } from '../src/url-consent.js'

export interface FakeManagerView {
  name: string
  configured?: boolean
  status?: unknown
}

export interface TestContextOptions {
  manager?: { list(): FakeManagerView[] } | undefined
  /** Mount the fake `mcpResources` service (default true). */
  resources?: boolean
  /** Optional fake user-questions answerer. When present the client declines/asks through it. */
  userQuestions?: { ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> } | undefined
  /** Optional calling agent passed with test tool executions. */
  agent?: unknown
  /** Optional fake DSH web server that can receive the URL consent route. */
  webServer?: UrlConsentWebServer | undefined
  /** Optional fake durable storage-domain facility for task record persistence. */
  storageDomain?: unknown
  /** Optional fake DSH credentials provider (references and OAuth records). */
  credentials?: unknown
  /** Optional fake DSH config editor used by the browser management API. */
  configEditor?: unknown
}

export interface TestContext {
  ctx: Context
  tools: Map<string, ToolDefinition>
  commands: Map<string, CommandDefinition>
  resourceProviders: Map<string, McpResourceProvider>
  warnings: string[]
  dispose(): Promise<void>
  invoke(name: string, args?: unknown, signal?: AbortSignal): Promise<unknown>
  requestResource(server: string, request: McpResourceRequest, signal?: AbortSignal): Promise<unknown>
  /** Late-bind an optional service and wake Cordis-style `ctx.inject` waiters. */
  provideService(name: string, value: unknown): void
  /** Emit a Cordis-style event to listeners registered by the plugin. */
  emit(event: string, ...args: unknown[]): void
}

export function createTestContext(options: TestContextOptions = {}): TestContext {
  const tools = new Map<string, ToolDefinition>()
  const commands = new Map<string, CommandDefinition>()
  const resourceProviders = new Map<string, McpResourceProvider>()
  const cleanups: Array<() => unknown> = []
  const warnings: string[] = []
  const providedServices = new Map<string, unknown>()
  const serviceWaiters = new Map<string, Set<() => void>>()
  const eventListeners = new Map<string, Set<(...args: unknown[]) => void>>()

  const resourceService = options.resources === false
    ? undefined
    : {
        register(server: string, provider: McpResourceProvider) {
          if (resourceProviders.has(server)) {
            throw new Error(`MCP resource server "${server}" is already registered in this scope`)
          }
          resourceProviders.set(server, provider)
          return () => {
            if (resourceProviders.get(server) === provider) resourceProviders.delete(server)
          }
        },
      }

  const logger = {
    warn: (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) },
    info: () => undefined,
    debug: () => undefined,
    error: (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) },
  }

  const lookup = (name: string): unknown => {
    if (providedServices.has(name)) return providedServices.get(name)
    if (name === 'mcpManager') return options.manager
    if (name === 'mcpResources') return resourceService
    if (name === 'userQuestions') return options.userQuestions
    if (name === 'webServer') return options.webServer
    if (name === 'storageDomain') return options.storageDomain
    if (name === 'credentials') return options.credentials
    if (name === 'configEditor') return options.configEditor
    return undefined
  }

  const ctx = {
    logger,
    effect(execute: () => unknown, _label?: string) {
      const result = execute()
      if (typeof result === 'function') cleanups.push(result as () => unknown)
      return result
    },
    tools: {
      get: (name: string) => tools.get(name),
      getAll: () => [...tools.values()],
      register(definition: ToolDefinition) {
        if (tools.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered`)
        tools.set(definition.name, definition)
        return () => {
          if (tools.get(definition.name) === definition) tools.delete(definition.name)
        }
      },
    },
    commands: {
      register(definition: CommandDefinition) {
        if (commands.has(definition.name)) throw new Error(`command "${definition.name}" is already registered`)
        commands.set(definition.name, definition)
        return () => {
          if (commands.get(definition.name) === definition) commands.delete(definition.name)
        }
      },
    },
    get: lookup,
    on(event: string, listener: (...args: unknown[]) => void) {
      let listeners = eventListeners.get(event)
      if (listeners === undefined) {
        listeners = new Set()
        eventListeners.set(event, listeners)
      }
      listeners.add(listener)
      return () => { listeners!.delete(listener) }
    },
    inject(dependencies: string[], callback: (inner: Context) => unknown) {
      return new Promise<void>((resolve, reject) => {
        const ready = (): boolean => dependencies.every(dep => lookup(dep) !== undefined)
        let started = false
        const run = (): void => {
          if (started || !ready()) return
          started = true
          for (const dep of dependencies) serviceWaiters.get(dep)?.delete(wake)
          Promise.resolve().then(() => callback(ctx)).then(() => resolve(), reject)
        }
        const wake = (): void => { run() }
        if (ready()) { run(); return }
        for (const dep of dependencies) {
          let waiters = serviceWaiters.get(dep)
          if (waiters === undefined) {
            waiters = new Set()
            serviceWaiters.set(dep, waiters)
          }
          waiters.add(wake)
        }
      })
    },
  } as unknown as Context

  return {
    ctx,
    tools,
    commands,
    resourceProviders,
    warnings,
    provideService(name, value) {
      providedServices.set(name, value)
      const waiters = serviceWaiters.get(name)
      if (waiters === undefined) return
      serviceWaiters.delete(name)
      for (const wake of [...waiters]) wake()
    },
    emit(event, ...args) {
      for (const listener of [...(eventListeners.get(event) ?? [])]) listener(...args)
    },
    async dispose() {
      while (cleanups.length > 0) {
        const cleanup = cleanups.pop()!
        await cleanup()
      }
    },
    async invoke(name, args = {}, signal = new AbortController().signal) {
      const definition = tools.get(name)
      if (definition === undefined) throw new Error(`test tool "${name}" is not registered`)
      return await definition.execute(args, {
        signal,
        ...options.agent === undefined ? {} : { agent: options.agent },
      } as ToolRunContext)
    },
    async requestResource(server, request, signal = new AbortController().signal) {
      const provider = resourceProviders.get(server)
      if (provider === undefined) throw new Error(`test resource server "${server}" is not registered`)
      return await provider.request(request, {
        signal,
        ...options.agent === undefined ? {} : { agent: options.agent },
      } as ToolExecution)
    },
  }
}

/** Extract the text blocks of a canonical MCP tool value. */
export function textOf(value: unknown): string {
  const content = (value as { content?: Array<{ type?: string; text?: string }> }).content ?? []
  return content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}
