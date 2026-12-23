/**
 * One external MCP server connection: the official SDK `Client` plus the
 * transport chosen by that server's config.
 *
 * v0.1 deliberately has no reconnect loop. A connection that is lost turns
 * its status into `failed` and later tool calls fail with a readable error;
 * reloading the plugin or editing the config reconnects from scratch.
 *
 * v0.2 adds resource access on the same connection (`resources/list`,
 * `resources/templates/list`, `resources/read`), exposed through the shared
 * `@deepseek-ai/dsh-mcp-resources` tools.
 *
 * v0.3 adds prompt listing and retrieval for the `/mcp-prompt` command. Prompts
 * are conversation templates, not model tools, and are never registered on
 * `ctx.tools`.
 *
 * v0.4 declares the form/URL elicitation capabilities, routes legacy
 * `elicitation/create` requests and 2026-07-28 `input_required` rounds through
 * the SDK driver, and answers them with DSH's user-questions service.
 *
 * v0.5 opts into the SDK listChanged handlers: modern connections auto-open a
 * subscriptions/listen stream and legacy connections receive the unsolicited
 * list-changed notifications. Refreshed tools are handed back to the plugin
 * for atomic re-registration.
 *
 * v0.6 installs the SDK Tasks extension on modern connections: a task-created
 * tools/call is polled through tasks/get, input_required snapshots are answered
 * through tasks/update (using the same DSH question flow), and the final tool
 * result is unwrapped for the tool bridge.
 */
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type ClientOptions,
  type ElicitRequest,
  type ElicitResult,
  type GetPromptResult,
  type ListPromptsResult,
  type Tool,
  type Transport,
} from '@modelcontextprotocol/client'
import { TasksClientExtension, type DetailedTask } from '@modelcontextprotocol/client/ext/tasks'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { McpResourceProvider, McpResourceRequest } from '@deepseek-ai/dsh-mcp-resources'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { ServerConfig } from './config.js'
import { describeError } from './errors.js'
import { LegacyCallToolResponseSchema, LegacyTaskResultSchema, LegacyTaskSchema, type LegacyTask } from './legacy-tasks.js'
import type { ServerState } from './status.js'
import { CLIENT_NAME, CLIENT_VERSION } from './version.js'

type ResourceResult = Awaited<ReturnType<McpResourceProvider['request']>>

/** Maximum SDK input-required retry rounds for one MCP request. */
const MAX_INPUT_REQUIRED_ROUNDS = 10

/** Delay a polling loop without swallowing the caller's abort reason. */
function waitForSignal(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** A per-request timeout large enough that the plugin's own timer is the only deadline. */
const SDK_TIMEOUT_DISABLED_MS = 2_147_483_647

/** Optional callbacks supplied by the plugin context. */
export interface McpConnectionOptions {
  /**
   * Answer one MCP elicitation form. When omitted, the client does not
   * declare the elicitation capability and the SDK cannot fulfil
   * `input_required` elicitation requests.
   */
  elicit?: (
    request: ElicitRequest,
    signal: AbortSignal,
    agent: Agent | undefined,
    context: ElicitationContext,
  ) => Promise<ElicitResult>
  /**
   * SDK list-changed handlers. Supplying them also opts into the 2026
   * subscriptions/listen stream (the SDK auto-opens it from the server's
   * listChanged capabilities) and registers the legacy notification handlers.
   */
  listChanged?: ClientOptions['listChanged']
}

/** Per-top-level-request elicitation state. */
export interface ElicitationContext {
  /** URL strings the user approved in this top-level request (2026 retries reuse consent). */
  acceptedUrls: Set<string>
  /** Resolves after the legacy 2025 completion notification for this URL elicitation. */
  waitForElicitationComplete(elicitationId: string): Promise<void>
}

/** One in-flight request: its caller identity and its pausable wall-clock deadline. */
interface ActiveRequest {
  agent?: Agent
  /** Pause the tool-call deadline until the returned function runs. */
  pauseTimeout(): () => void
  /** Raise the remaining deadline to at least this many milliseconds. */
  extendTimeout(ms: number): void
}

/** Build the SDK transport for one resolved server config. */
export function createTransport(config: ServerConfig): Transport {
  switch (config.transport) {
    case 'stdio':
      return new StdioClientTransport({
        command: config.command,
        args: config.args,
        // Never pass the whole parent environment to an MCP server: the DSH
        // helper removes credential-shaped variables and stale DSH_* facts.
        env: { ...scrubbedParentEnv(), ...config.env },
        ...config.cwd === undefined || config.cwd === '' ? {} : { cwd: config.cwd },
      })
    case 'streamable-http':
      return new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers: config.headers },
      })
  }
}

/**
 * Owns one MCP `Client` and its lifecycle. `connect()` records failures in
 * `status` instead of letting one bad server break the plugin.
 */
export class McpConnection {
  readonly name: string
  readonly config: ServerConfig
  /** Provider registered with `ctx.mcpResources` while this connection is live. */
  readonly resources: McpResourceProvider

  private readonly client: Client
  private readonly transport: Transport
  private currentStatus: ServerState = { state: 'connecting' }
  private closing: Promise<void> | undefined
  private closedByUs = false
  /**
   * In-flight requests. Legacy (2025-era) servers can send `elicitation/create`
   * without a protocol-level link to the originating request, so the active
   * context is the only attribution available there. Their deadlines are
   * paused while a user answers an elicitation.
   */
  private readonly activeRequests = new Set<ActiveRequest>()
  /** Cleared when no top-level request remains active. */
  private readonly acceptedUrlElicitations = new Set<string>()
  private readonly completedElicitationIds = new Set<string>()
  private readonly elicitationCompletionWaiters = new Map<string, Set<() => void>>()
  private readonly elicit?: NonNullable<McpConnectionOptions['elicit']>
  private readonly tasks: TasksClientExtension

  constructor(name: string, config: ServerConfig, options: McpConnectionOptions = {}) {
    this.name = name
    this.config = config
    this.elicit = options.elicit
    this.tasks = new TasksClientExtension()
    this.client = new Client(
      { name: CLIENT_NAME, version: CLIENT_VERSION },
      {
        // Only claim elicitation when a handler is actually installed. No
        // sampling or roots support is declared. The legacy Tasks capability
        // advertises cancellation (legacy task-augmented tools/call itself is
        // requested with a per-request `task` field, not a client capability).
        capabilities: {
          ...options.elicit === undefined ? {} : { elicitation: { form: {}, url: {} } },
          tasks: { cancel: {} },
        },
        // The SDK defaults to the legacy 2025 handshake. Opt into probing
        // `server/discover` first so both 2026-07-28 and older servers work.
        versionNegotiation: { mode: 'auto' },
        // The SDK driver fulfils 2026-07-28 input_required rounds through the
        // registered elicitation handler and retries until a complete result
        // or this round cap. The outer per-call timeout still bounds the whole
        // flow.
        inputRequired: { autoFulfill: true, maxRounds: MAX_INPUT_REQUIRED_ROUNDS },
        extensions: [this.tasks],
        ...options.listChanged === undefined ? {} : { listChanged: options.listChanged },
      },
    )
    this.transport = createTransport(config)
    this.resources = {
      request: (request, exec) => this.requestResource(request, exec.signal, exec.agent),
    }

    if (options.elicit !== undefined) {
      const elicit = options.elicit
      this.client.setRequestHandler('elicitation/create', async (request, ctx) => {
        const { agent, resume, context, extendTimeout } = this.beginElicitation()
        try {
          const result = await elicit(request, ctx.mcpReq.signal, agent, context)
          if (request.params.mode === 'url' && result.action === 'accept') {
            // Once the user consents, give the out-of-band browser flow at
            // least the elicitation budget to finish before the normal tool
            // deadline can expire.
            extendTimeout(this.config.elicitationTimeoutMs)
          }
          return result
        } finally {
          resume()
        }
      })
      // 2025-11-25 only: the server reports that the out-of-band URL flow is
      // complete. Wake the waiting question's race so its panel can close.
      this.client.setNotificationHandler('notifications/elicitation/complete', (notification) => {
        const id = notification.params.elicitationId
        this.completedElicitationIds.add(id)
        const waiters = this.elicitationCompletionWaiters.get(id)
        if (waiters === undefined) return
        this.elicitationCompletionWaiters.delete(id)
        for (const resolve of waiters) resolve()
      })
    }

    this.client.onclose = () => {
      if (this.closedByUs) return
      if (this.currentStatus.state === 'connected' || this.currentStatus.state === 'connecting') {
        this.currentStatus = { state: 'failed', error: 'connection closed' }
      }
    }
  }

  /** Latest connection state, read by `/mcp-status`. */
  get status(): ServerState {
    return this.currentStatus
  }

  /** Update the tool count shown by `/mcp-status` after a list change. */
  setToolCount(count: number): void {
    if (this.currentStatus.state === 'connected') {
      this.currentStatus = { state: 'connected', tools: count }
    }
  }

  /** Protocol revision negotiated by the SDK, when connected. */
  get protocolVersion(): string | undefined {
    try {
      return this.client.getNegotiatedProtocolVersion()
    } catch {
      return undefined
    }
  }

  /**
   * Connect and list the server's tools. Rejects (after recording `failed`)
   * when either step fails; the caller decides how to report it.
   */
  async connect(): Promise<Tool[]> {
    try {
      await this.client.connect(this.transport)
      if (this.closedByUs) throw new Error('connection was closed during startup')

      const capabilities = this.client.getServerCapabilities()
      const tools = capabilities?.tools === undefined
        ? []
        // No cursor: the SDK aggregates every page (bounded by its page cap).
        : (await this.client.listTools(undefined, { cacheMode: 'refresh' })).tools

      if (this.closedByUs) throw new Error('connection was closed during startup')
      this.currentStatus = { state: 'connected', tools: tools.length }
      return tools
    } catch (error) {
      this.currentStatus = { state: 'failed', error: describeError(error) }
      await this.dispose().catch(() => undefined)
      throw new Error(`mcp-client(${this.name}): connection failed: ${describeError(error)}`, { cause: error })
    }
  }

  /**
   * Shared cancellation, timeout, connection-state and error-context wrapper
   * for every MCP request made over this connection.
   */
  private async runRequest<T>(
    signal: AbortSignal,
    description: string,
    agent: Agent | undefined,
    run: (options: { signal: AbortSignal; timeout: number }) => Promise<T>,
  ): Promise<T> {
    if (this.currentStatus.state !== 'connected') {
      const detail = this.currentStatus.state === 'failed' ? this.currentStatus.error : 'server is not connected'
      throw new Error(`mcp-client(${this.name}): ${description} cannot run: ${detail}`)
    }
    if (signal.aborted) {
      throw new Error(`mcp-client(${this.name}): ${description} was cancelled`, { cause: signal.reason })
    }

    const timeoutMs = this.config.toolCallTimeoutMs
    const requestAbort = new AbortController()
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let startedAt = Date.now()
    let remaining = timeoutMs
    let pauseCount = 0

    const clearTimer = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
    const startTimer = (ms: number): void => {
      clearTimer()
      timer = setTimeout(() => {
        timer = undefined
        timedOut = true
        requestAbort.abort(new Error(`mcp-client(${this.name}): ${description} timed out after ${timeoutMs} ms`))
      }, ms)
    }
    startTimer(remaining)

    const extendTimeout = (ms: number): void => {
      if (pauseCount === 0) {
        remaining = Math.max(0, remaining - (Date.now() - startedAt))
        startedAt = Date.now()
      }
      remaining = Math.max(remaining, ms)
      if (pauseCount === 0) startTimer(remaining)
    }

    const active: ActiveRequest = {
      ...agent === undefined ? {} : { agent },
      extendTimeout,
      pauseTimeout: () => {
        if (pauseCount === 0) {
          clearTimer()
          remaining -= Date.now() - startedAt
        }
        pauseCount += 1
        let resumed = false
        return () => {
          if (resumed) return
          resumed = true
          pauseCount -= 1
          if (pauseCount === 0) {
            if (remaining <= 0) {
              timedOut = true
              requestAbort.abort(new Error(`mcp-client(${this.name}): ${description} timed out after ${timeoutMs} ms`))
            } else {
              startedAt = Date.now()
              startTimer(remaining)
            }
          }
        }
      },
    }
    this.activeRequests.add(active)

    const combined = AbortSignal.any([signal, requestAbort.signal])
    const options = {
      signal: combined,
      // The timer above is the plugin's deadline. Give the SDK a far-away
      // per-request timeout so its timer cannot count time a user spends
      // answering an elicitation request.
      timeout: SDK_TIMEOUT_DISABLED_MS,
    }

    try {
      return await run(options)
    } catch (error) {
      if (signal.aborted) {
        throw new Error(`mcp-client(${this.name}): ${description} was cancelled`, { cause: signal.reason })
      }
      if (timedOut) {
        throw new Error(`mcp-client(${this.name}): ${description} timed out after ${timeoutMs} ms`, { cause: error })
      }
      throw new Error(`mcp-client(${this.name}): ${description} failed: ${describeError(error)}`, { cause: error })
    } finally {
      clearTimer()
      this.activeRequests.delete(active)
      // A URL-mode waiting panel uses the request lifetime as its stop
      // signal. Aborting it here closes that panel when the request settles,
      // even if the server never sent a completion notification.
      requestAbort.abort(new Error(`mcp-client(${this.name}): ${description} finished`))
      if (this.activeRequests.size === 0) {
        this.acceptedUrlElicitations.clear()
        this.completedElicitationIds.clear()
        this.elicitationCompletionWaiters.clear()
      }
    }
  }

  /** Wait for the 2025 completion notification, including one already received. */
  private waitForElicitationComplete(elicitationId: string): Promise<void> {
    if (this.completedElicitationIds.has(elicitationId)) return Promise.resolve()
    return new Promise((resolve) => {
      let waiters = this.elicitationCompletionWaiters.get(elicitationId)
      if (waiters === undefined) {
        waiters = new Set()
        this.elicitationCompletionWaiters.set(elicitationId, waiters)
      }
      waiters.add(resolve)
    })
  }

  /**
   * Prepare for an elicitation request: pause every in-flight deadline while
   * the user answers, and resolve the single calling agent (legacy requests
   * have no protocol-level request correlation). Refuse to guess when
   * concurrent requests belong to different agents.
   */
  private beginElicitation(): {
    agent: Agent | undefined
    resume: () => void
    context: ElicitationContext
    extendTimeout: (ms: number) => void
  } {
    const agents = new Map<Agent['id'], Agent>()
    for (const request of this.activeRequests) {
      if (request.agent !== undefined) agents.set(request.agent.id, request.agent)
    }
    if (agents.size > 1) {
      throw new Error(
        `mcp-client(${this.name}): cannot attribute a legacy elicitation request because requests from `
        + `${agents.size} different agents are in flight`,
      )
    }
    const resumers = [...this.activeRequests].map(request => request.pauseTimeout())
    let resumed = false
    return {
      agent: agents.values().next().value,
      context: {
        acceptedUrls: this.acceptedUrlElicitations,
        waitForElicitationComplete: (elicitationId: string) => this.waitForElicitationComplete(elicitationId),
      },
      extendTimeout: (ms: number) => {
        for (const request of this.activeRequests) request.extendTimeout(ms)
      },
      resume: () => {
        if (resumed) return
        resumed = true
        for (const resumer of resumers.reverse()) resumer()
      },
    }
  }

  /**
   * Forward one `tools/call`, combining the caller's cancellation with a
   * per-call timeout. Errors always name the server and upstream tool.
   */
  async callTool(
    rawName: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    agent?: Agent,
    taskSupport?: 'required' | 'optional' | 'forbidden',
  ): Promise<unknown> {
    return await this.runRequest(signal, `tool "${rawName}"`, agent, async options => {
      if (this.useLegacyTaskSupport(taskSupport)) {
        return await this.callLegacyTask(rawName, args, options.signal, options)
      }
      const outcome = await this.tasks.callTool({ name: rawName, arguments: args }, options)
      if (outcome.kind === 'result') return outcome.result
      return await this.followTask(outcome.task.taskId, agent, options.signal)
    })
  }

  /** Whether this legacy tool is required to run as a task by both server and tool metadata. */
  private useLegacyTaskSupport(taskSupport: 'required' | 'optional' | 'forbidden' | undefined): boolean {
    if (this.client.getProtocolEra() !== 'legacy') return false
    if (taskSupport !== 'required') return false
    const capabilities = this.client.getServerCapabilities() as
      | { tasks?: { requests?: { tools?: { call?: unknown } } } }
      | undefined
    return capabilities?.tasks?.requests?.tools?.call !== undefined
  }

  /** Send a 2025-11-25 task-augmented tools/call when the tool requires task support. */
  private async callLegacyTask(
    rawName: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    requestOptions: { signal: AbortSignal; timeout: number },
  ): Promise<unknown> {
    const response = await this.client.request(
      { method: 'tools/call', params: { name: rawName, arguments: args, task: {} } },
      LegacyCallToolResponseSchema,
      requestOptions,
    )
    const task = (response as { task?: LegacyTask }).task
    if (task === undefined) return response as unknown as CallToolResult
    return await this.followLegacyTask(task, signal, requestOptions)
  }

  /** Poll tasks/get for a 2025 task; tasks/result delivers input requests and the final result. */
  private async followLegacyTask(
    initialTask: LegacyTask,
    signal: AbortSignal,
    requestOptions: { signal: AbortSignal; timeout: number },
  ): Promise<CallToolResult> {
    const taskId = initialTask.taskId
    let task = initialTask
    try {
      while (true) {
        if (task.status === 'input_required' || task.status === 'completed'
          || task.status === 'failed' || task.status === 'cancelled') {
          // tasks/result blocks until terminal and, while waiting on an
          // input_required task, lets the server send its elicitation requests.
          return await this.client.request(
            { method: 'tasks/result', params: { taskId } },
            LegacyTaskResultSchema,
            requestOptions,
          ) as unknown as CallToolResult
        }
        const delayMs = Math.max(0, task.pollInterval ?? 1_000)
        await waitForSignal(delayMs, signal)
        task = await this.client.request(
          { method: 'tasks/get', params: { taskId } },
          LegacyTaskSchema,
          requestOptions,
        )
      }
    } catch (error) {
      this.cancelLegacyTask(taskId)
      throw error
    }
  }

  /** Best-effort 2025 tasks/cancel after an interrupted task wait. */
  private cancelLegacyTask(taskId: string): void {
    const capabilities = this.client.getServerCapabilities() as { tasks?: { cancel?: unknown } } | undefined
    if (capabilities?.tasks?.cancel === undefined) return
    void this.client.request(
      { method: 'tasks/cancel', params: { taskId } },
      LegacyTaskSchema,
      { signal: AbortSignal.timeout(2_000) },
    ).catch(() => undefined)
  }

  /** Best-effort tasks/cancel after an interrupted wait. */
  private cancelTask(taskId: string): void {
    void this.tasks.cancel(taskId, { signal: AbortSignal.timeout(2_000) }).catch(() => undefined)
  }

  /**
   * Answer a task's outstanding inputRequests. Uses the same DSH question
   * callback as the MRTR elisitation path and the same top-level request
   * context (accepted URLs, completion notifications, paused deadlines).
   */
  private async answerTaskInputs(
    task: Extract<DetailedTask, { status: 'input_required' }>,
    answered: Set<string>,
    agent: Agent | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const elicit = this.elicit
    if (elicit === undefined) {
      throw new Error(`mcp-client(${this.name}): task ${task.taskId} requests input, but no user-questions handler is available`)
    }

    const responses: Record<string, ElicitResult> = {}
    for (const [key, request] of Object.entries(task.inputRequests)) {
      if (answered.has(key)) continue
      if (request.method !== 'elicitation/create') {
        throw new Error(`mcp-client(${this.name}): task ${task.taskId} requests unsupported input method ${JSON.stringify(request.method)}`)
      }
      const lease = this.beginElicitation()
      try {
        const result = await elicit(request as ElicitRequest, signal, agent ?? lease.agent, lease.context)
        if ((request as ElicitRequest).params?.mode === 'url' && result.action === 'accept') {
          lease.extendTimeout(this.config.elicitationTimeoutMs)
        }
        responses[key] = result
      } finally {
        lease.resume()
      }
    }

    if (Object.keys(responses).length === 0) return
    await this.tasks.update(task.taskId, responses, { signal })
    for (const key of Object.keys(responses)) answered.add(key)
  }

  /**
   * Poll a task until it is terminal. input_required prompts go through the
   * same userQuestions callback; failed/cancelled task states fail the tool
   * call. Caller abort and tool deadlines attempt tasks/cancel.
   */
  private async followTask(
    taskId: string,
    agent: Agent | undefined,
    signal: AbortSignal,
  ): Promise<CallToolResult> {
    const answered = new Set<string>()
    let terminal
    try {
      terminal = await this.tasks.waitFor(taskId, {
        signal,
        onUpdate: async task => {
          if (task.status === 'input_required') {
            await this.answerTaskInputs(task, answered, agent, signal)
          }
        },
      })
    } catch (error) {
      // The wait was interrupted (caller abort/deadline) or an input could
      // not be answered. Ask the server to cancel, best effort.
      this.cancelTask(taskId)
      throw error
    }

    if (terminal.status === 'completed') return terminal.result as unknown as CallToolResult
    if (terminal.status === 'failed') {
      throw new Error(`task ${taskId} failed: ${JSON.stringify(terminal.error)}`)
    }
    throw new Error(`task ${taskId} was cancelled`)
  }

  /**
   * Run one resource operation with the same timeout and cancellation
   * semantics as a tool call. The SDK owns cursor paging; an explicit cursor
   * is passed through unchanged.
   */
  private async requestResource(
    request: McpResourceRequest,
    signal: AbortSignal,
    agent?: Agent,
  ): Promise<ResourceResult> {
    const label = request.method === 'resources/read'
      ? `resource request "${request.method}" for ${JSON.stringify(request.uri)}`
      : `resource request "${request.method}"`

    return await this.runRequest(signal, label, agent, async (options) => {
      const listable = this.client.getServerCapabilities()?.resources !== undefined
      switch (request.method) {
        case 'resources/list':
          return (listable
            ? await this.client.listResources(
                request.cursor === undefined ? undefined : { cursor: request.cursor },
                options,
              )
            : { resources: [] }) as ResourceResult
        case 'resources/templates/list':
          return (listable
            ? await this.client.listResourceTemplates(
                request.cursor === undefined ? undefined : { cursor: request.cursor },
                options,
              )
            : { resourceTemplates: [] }) as ResourceResult
        case 'resources/read':
          return (await this.client.readResource({ uri: request.uri }, options)) as ResourceResult
        default: {
          const unsupported: never = request
          throw new Error(`mcp-client(${this.name}): unsupported ${JSON.stringify(unsupported)}`)
        }
      }
    })
  }

  /** List every prompt advertised by the server (the SDK aggregates pages). */
  async listPrompts(signal: AbortSignal, agent?: Agent): Promise<ListPromptsResult['prompts']> {
    return await this.runRequest(signal, 'prompt list request', agent, async (options) => {
      if (this.client.getServerCapabilities()?.prompts === undefined) return []
      return (await this.client.listPrompts(undefined, options)).prompts
    })
  }

  /** Fetch one prompt, forwarding string arguments unchanged. */
  async getPrompt(
    rawName: string,
    args: Record<string, string> | undefined,
    signal: AbortSignal,
    agent?: Agent,
  ): Promise<GetPromptResult> {
    return await this.runRequest(signal, `prompt ${JSON.stringify(rawName)}`, agent, options =>
      this.client.getPrompt(
        { name: rawName, ...args === undefined ? {} : { arguments: args } },
        options,
      ))
  }

  /** Close the SDK client (and, for stdio, its child process). Idempotent. */
  dispose(): Promise<void> {
    if (this.closing !== undefined) return this.closing
    this.closedByUs = true
    if (this.currentStatus.state === 'connected' || this.currentStatus.state === 'connecting') {
      this.currentStatus = { state: 'failed', error: 'connection closed' }
    }
    this.closing = Promise.resolve()
      .then(() => this.client.close())
      .then(() => undefined, () => undefined)
    return this.closing
  }
}
