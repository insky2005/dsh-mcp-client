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
 * v0.3 adds prompt listing and retrieval for the `/mcp-connector prompt` command. Prompts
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
  type AuthProvider,
  type CallToolResult,
  type ClientOptions,
  type ElicitRequest,
  type ElicitResult,
  type GetPromptResult,
  RELATED_TASK_META_KEY,
  specTypeSchemas,
  type ListPromptsResult,
  type ListResourcesResult,
  type ListResourceTemplatesResult,
  type Tool,
  type Transport,
} from '@modelcontextprotocol/client'
import { TasksClientExtension, TASK_STATUSES, type DetailedTask } from '@modelcontextprotocol/client/ext/tasks'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { McpResourceProvider, McpResourceRequest } from '@deepseek-ai/dsh-mcp-resources'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { DEFAULT_RECONNECT_CONFIG, type ReconnectConfig, type ServerConfig } from './config.js'
import { describeError } from './errors.js'
import { LegacyCallToolResponseSchema, LegacyTaskListResultSchema, LegacyTaskResultSchema, LegacyTaskSchema, type LegacyTask } from './legacy-tasks.js'
import { taskRecordKey, type TaskRecord, type TaskRecordStore } from './task-store.js'
import { z } from 'zod'
import type { ServerState } from './status.js'
import { CLIENT_NAME, CLIENT_VERSION } from './version.js'
import { SecretRedactor, resolveServerConfig, type CredentialResolver } from './templates.js'
import { McpOAuth, type OAuthCallbacks } from './oauth.js'
import { openExternalUrl } from './url-open.js'

type ResourceResult = Awaited<ReturnType<McpResourceProvider['request']>>

/** Maximum SDK input-required retry rounds for one MCP request. */
const MAX_INPUT_REQUIRED_ROUNDS = 10

/** A per-request timeout large enough that the plugin's own timer is the only deadline. */
const SDK_TIMEOUT_DISABLED_MS = 2_147_483_647

/** Custom notification schemas for both Tasks vocabularies: only taskId is needed to wake polling. */
const TaskNotificationParamsSchema = z.object({ taskId: z.string() }).passthrough()

/**
 * 2026 Tasks extension: CreateTaskResult may answer any supported request, not
 * just tools/call. These are the request methods this plugin actually issues;
 * their normal result validators come from the SDK's public spec schema set.
 */
const TASK_CAPABLE_REQUEST_SCHEMAS = {
  'tools/list': 'ListToolsResult',
  'prompts/list': 'ListPromptsResult',
  'prompts/get': 'GetPromptResult',
  'resources/list': 'ListResourcesResult',
  'resources/templates/list': 'ListResourceTemplatesResult',
  'resources/read': 'ReadResourceResult',
  'completion/complete': 'CompleteResult',
} as const

type TaskCapableMethod = keyof typeof TASK_CAPABLE_REQUEST_SCHEMAS
type TaskCapableSchemaName = (typeof TASK_CAPABLE_REQUEST_SCHEMAS)[TaskCapableMethod]

type TaskHandleResult = { taskId: string; status: TaskRecord['status'] }
type TaskAwareResult = { kind: 'task'; task: TaskHandleResult } | { kind: 'result'; value: unknown }

function isStandardSchemaLike(value: unknown): boolean {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false
  return typeof (value as { '~standard'?: { validate?: unknown } })['~standard']?.validate === 'function'
}

function isTaskHandleResult(value: unknown): value is { resultType: 'task'; taskId: string; status: TaskRecord['status'] } {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { resultType?: unknown; taskId?: unknown; status?: unknown }
  return candidate.resultType === 'task'
    && typeof candidate.taskId === 'string'
    && typeof candidate.status === 'string'
    && (TASK_STATUSES as readonly string[]).includes(candidate.status)
}

/** Raised when a passive connection needs an explicit browser authorization. */
export class OAuthAuthorizationRequiredError extends Error {
  constructor() {
    super('OAuth authorization is required')
    this.name = 'OAuthAuthorizationRequiredError'
  }
}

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
  /** Durable task records; when omitted, task progress is only kept in memory. */
  taskStore?: TaskRecordStore
  /** Non-fatal diagnostics (for example a failed task-record write). */
  onWarning?: (message: string) => void
  /** Resolves credential templates for each new connection attempt. */
  credentials?: CredentialResolver
  /** Called after a successful reconnect, with a fresh tools/list snapshot. */
  onReconnected?: (tools: Tool[]) => void
  /** OAuth owner for a Streamable HTTP server, when configured. */
  oauth?: McpOAuth
  /** Browser opener used for OAuth authorization; overridable in tests/hosts. */
  openAuthorizationUrl?: (url: string) => Promise<void>
}

/** Per-top-level-request elicitation state. */
export interface ElicitationContext {
  /** URL strings the user approved in this top-level request (2026 retries reuse consent). */
  acceptedUrls: Set<string>
  /** Resolves after the legacy 2025 completion notification for this URL elicitation. */
  waitForElicitationComplete(elicitationId: string): Promise<void>
  /** Cancel the in-flight request(s) that initiated this elicitation. */
  cancelRequest(): void
  /** Aborts when one of the requests that opened this elicitation settles. */
  requestSettled: AbortSignal | undefined
}

/** One in-flight request: its caller identity and its pausable wall-clock deadline. */
interface ActiveRequest {
  agent?: Agent
  /** Pause the tool-call deadline until the returned function runs. */
  pauseTimeout(): () => void
  /** Raise the remaining deadline to at least this many milliseconds. */
  extendTimeout(ms: number): void
  /** Abort this request from a user-facing cancellation control. */
  cancel(): void
  /** Aborts when this request succeeds, fails, times out or is cancelled. */
  settled: AbortSignal
}

/** Build the SDK transport for one resolved server config. */
export function createTransport(config: ServerConfig, authProvider?: AuthProvider): Transport {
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
        ...authProvider === undefined ? {} : { authProvider },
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

  private client!: Client
  private transport!: Transport
  private currentStatus: ServerState = { state: 'connecting' }
  private closing: Promise<void> | undefined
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
  private tasks!: TasksClientExtension
  private readonly taskStore?: TaskRecordStore
  private readonly onWarning?: (message: string) => void
  private readonly taskNotificationVersions = new Map<string, number>()
  private readonly taskNotificationWaiters = new Map<string, Set<() => void>>()
  private readonly lifecycleAbort = new AbortController()
  private readonly redactor = new SecretRedactor()
  private readonly credentials?: CredentialResolver
  private readonly clientOptions: Pick<McpConnectionOptions, 'elicit' | 'listChanged'>
  private closingClient: Promise<void> | undefined
  private readonly onReconnected?: (tools: Tool[]) => void
  private readonly oauth?: McpOAuth
  private oauthServerUrl?: string
  private readonly openAuthorizationUrl?: (url: string) => Promise<void>
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private reconnectAttempts = 0
  private reconnectAttemptPromise: Promise<void> | undefined
  private reconnectNowPromise: Promise<void> | undefined
  private authorizationInProgress = false
  private disposed = false
  private readonly connectionWaiters = new Set<(connected: boolean) => void>()
  private readonly activeTaskFollowers = new Set<string>()
  private readonly resumingTasks = new Set<string>()

  constructor(name: string, config: ServerConfig, options: McpConnectionOptions = {}) {
    this.name = name
    this.config = { ...config, reconnect: { ...DEFAULT_RECONNECT_CONFIG, ...(config.reconnect ?? {}) } }
    this.clientOptions = {
      ...options.elicit === undefined ? {} : { elicit: options.elicit },
      ...options.listChanged === undefined ? {} : { listChanged: options.listChanged },
    }
    this.credentials = options.credentials
    this.onReconnected = options.onReconnected
    this.oauth = options.oauth
    this.openAuthorizationUrl = options.openAuthorizationUrl
    this.oauth?.setSecretSink(value => { this.redactor.remember(value) })
    this.elicit = options.elicit
    this.taskStore = options.taskStore
    this.onWarning = options.onWarning
    this.createClient()

    this.resources = {
      request: (request, exec) => this.requestResource(request, exec.signal, exec.agent),
    }
  }

  /**
   * Create one SDK client generation. Every generation gets its own transport,
   * Tasks extension, notification handlers and task-aware dispatch; stale
   * generations become inert because their `onclose` checks the current client.
   */
  private createClient(): void {
    const options = this.clientOptions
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
          tasks: { list: {}, cancel: {} },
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
    const current = this.client
    this.installTaskAwareRequestDispatch()

    // 2026 Tasks extension pushes `notifications/tasks`; 2025-11-25 pushes the
    // optional `notifications/tasks/status`. Both are only wakeups: the next
    // tasks/get still provides the validated snapshot (and final result).
    current.setNotificationHandler('notifications/tasks', { params: TaskNotificationParamsSchema }, (params) => {
      this.noteTaskNotification(params.taskId)
    })
    current.setNotificationHandler('notifications/tasks/status', { params: TaskNotificationParamsSchema }, (params) => {
      this.noteTaskNotification(params.taskId)
    })

    if (options.elicit !== undefined) {
      const elicit = options.elicit
      current.setRequestHandler('elicitation/create', async (request, ctx) => {
        const { agent, resume, context, extendTimeout } = this.beginElicitation()
        try {
          const result = await elicit(request, ctx.mcpReq.signal, agent, context)
          if (request.params.mode === 'url' && result.action === 'accept') {
            // Once the user consents, give the out-of-band browser flow at
            // least the elicitation budget to finish before the normal tool
            // deadline can expire.
            extendTimeout(this.config.elicitationTimeoutMs)
          }
          // 2025-11-25: every response related to a task must echo the
          // related-task metadata it arrived with (e.g. an elicitation issued
          // while executing a task-augmented tools/call).
          const relatedTask = (request.params as { _meta?: Record<string, unknown> })._meta?.[RELATED_TASK_META_KEY]
          if (relatedTask === undefined) return result
          return {
            ...result,
            _meta: {
              ...(result as { _meta?: Record<string, unknown> })._meta,
              [RELATED_TASK_META_KEY]: relatedTask,
            },
          } as typeof result
        } finally {
          resume()
        }
      })
      // 2025-11-25 only: the server reports that the out-of-band URL flow is
      // complete. Wake the waiting question's race so its panel can close.
      current.setNotificationHandler('notifications/elicitation/complete', (notification) => {
        const id = notification.params.elicitationId
        this.completedElicitationIds.add(id)
        const waiters = this.elicitationCompletionWaiters.get(id)
        if (waiters === undefined) return
        this.elicitationCompletionWaiters.delete(id)
        for (const resolve of waiters) resolve()
      })
    }

    current.onclose = () => {
      if (this.disposed || current !== this.client) return
      if (this.currentStatus.state === 'connected') {
        this.handleConnectionLoss(current, 'connection closed')
      }
    }
    current.onerror = (error) => {
      if (this.disposed || current !== this.client || this.currentStatus.state !== 'connected') return
      // HTTP transports report network and stream failures through onerror,
      // not necessarily onclose. Treat an established generation's transport
      // error as a lost connection and let requests/tasks resume on the next.
      this.handleConnectionLoss(current, `connection error: ${describeError(error)}`)
    }
  }

  /** Latest connection state, read by `/mcp-connector status`. */
  get status(): ServerState {
    return this.currentStatus
  }

  /** Update the tool count shown by `/mcp-connector status` after a list change. */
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

  /** Exposed so the plugin's credentials/record-updated listener can match this server. */
  get oauthCredentialKey(): string | undefined {
    return this.oauth?.key
  }

  /** A credential reference changed: rebuild an established/failed/reconnecting connection now. */
  credentialsChanged(): void {
    if (this.disposed || !this.canReconnectNow()) return
    void this.reconnectNow().catch((error) => {
      this.onWarning?.(`mcp-client(${this.name}): credential-triggered reconnect failed: ${this.safeText(error)}`)
    })
  }

  /**
   * OAuth grant record changed. A connected transport reads the latest token
   * from ctx.credentials on every request, so no disruptive reconnect is needed;
   * when no connection is live, a newly supplied/updated record reconnects now.
   */
  oauthRecordChanged(): void {
    if (this.disposed || this.oauth === undefined || this.oauth.hasPendingAuthorization) return
    if (this.currentStatus.state === 'connected') return
    this.credentialsChanged()
  }

  private canReconnectNow(): boolean {
    if (this.disposed) return false
    const state = this.currentStatus.state
    if (state === 'connecting') return false
    if (state === 'reconnecting' && this.reconnectTimer === undefined) return false
    if (state === 'authorizing' && (this.authorizationInProgress || this.oauth?.hasPendingAuthorization === true)) return false
    return true
  }

  /** Immediately retry the connection, resetting the automatic retry budget. */
  reconnectNow(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.reconnectNowPromise !== undefined) return this.reconnectNowPromise
    const run = this.reconnectNowInternal().finally(() => {
      if (this.reconnectNowPromise === run) this.reconnectNowPromise = undefined
    })
    this.reconnectNowPromise = run
    return run
  }

  private async reconnectNowInternal(): Promise<void> {
    if (this.disposed) return
    if (this.oauth?.hasPendingAuthorization === true) {
      throw new Error(`mcp-client(${this.name}): OAuth authorization is already in progress`)
    }
    const attempt = this.reconnectAttemptPromise
    if (attempt !== undefined) {
      await attempt
      if (this.disposed) return
      if (this.currentStatus.state === 'connected') return
    }
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    this.reconnectAttempts = 1
    if (this.currentStatus.state === 'connected') {
      this.currentStatus = {
        state: 'reconnecting', attempt: 1, maxAttempts: this.config.reconnect.maxAttempts,
        lastError: 'manual reconnect',
      }
    }
    await this.closeCurrentClient()
    if (this.disposed) return
    await this.runReconnectAttempt()
  }

  private runReconnectAttempt(): Promise<void> {
    if (this.reconnectAttemptPromise !== undefined) return this.reconnectAttemptPromise
    const run = this.attemptReconnect().finally(() => {
      if (this.reconnectAttemptPromise === run) this.reconnectAttemptPromise = undefined
    })
    this.reconnectAttemptPromise = run
    return run
  }

  /** Format an error with every resolved or issued secret removed. */
  private safeText(error: unknown): string {
    return this.redactor.redact(describeError(error))
  }

  /** Establish a fresh SDK generation and load its initial tools list. */
  private async establish(client: Client): Promise<Tool[]> {
    const resolved = await resolveServerConfig(
      this.config, this.name, this.credentials, this.redactor, this.lifecycleAbort.signal,
    )
    let authProvider: AuthProvider | undefined
    if (resolved.transport === 'streamable-http' && this.oauth !== undefined) {
      this.oauthServerUrl = resolved.url
      // Connections never open the browser passively. Reuse an unexpired
      // access token or refresh it; an unrefreshable grant waits for the user
      // to run `/mcp-connector auth <serverName>`.
      const token = await this.oauth.tryAccessToken(resolved.url, this.lifecycleAbort.signal)
      if (token === undefined) {
        this.currentStatus = {
          state: 'authorizing',
          lastError: `OAuth authorization is required — run /mcp-connector auth ${this.name}`,
        }
        throw new OAuthAuthorizationRequiredError()
      }
      authProvider = this.oauth.transportAuth(resolved.url, this.lifecycleAbort.signal)
    }
    this.transport = createTransport(resolved, authProvider)
    await client.connect(this.transport)
    if (this.disposed) throw new Error('connection was closed during startup')

    const capabilities = client.getServerCapabilities()
    const tools = capabilities?.tools === undefined
      ? []
      // No cursor: the SDK aggregates every page (bounded by its page cap).
      : (await client.listTools(undefined, { cacheMode: 'refresh' })).tools
    if (this.disposed) throw new Error('connection was closed during startup')
    return tools
  }

  /** Wake task-follow loops and callers waiting for a successful connection. */
  private notifyConnection(connected: boolean): void {
    for (const wake of [...this.connectionWaiters]) wake(connected)
    if (connected) this.connectionWaiters.clear()
  }

  /** Connection-owned callbacks for the OAuth owner's browser flow. */
  private oauthCallbacks(): OAuthCallbacks {
    return {
      onAuthorizationUrl: (url) => {
        if (this.disposed) return
        this.currentStatus = { state: 'authorizing', authorizationUrl: url }
        this.notifyConnection(false)
        const open = this.openAuthorizationUrl ?? openExternalUrl
        void open(url).catch((error) => {
          this.onWarning?.(`mcp-client(${this.name}): could not open the OAuth authorization page: ${this.safeText(error)}`)
        })
      },
      onAuthorized: () => {
        this.authorizationInProgress = false
        void this.connectAfterAuthorization()
      },
      onFailed: (error) => {
        this.authorizationInProgress = false
        if (this.disposed) return
        const text = this.safeText(error)
        this.currentStatus = { state: 'failed', error: text }
        this.notifyConnection(false)
        this.onWarning?.(`mcp-client(${this.name}): ${text}`)
      },
    }
  }

  /** Retry the connection immediately after the browser flow stores a token. */
  private async connectAfterAuthorization(): Promise<void> {
    if (this.disposed) return
    // Fresh authorization may be replacing a healthy older generation (the
    // explicit `/mcp-connector auth` path). Close that client before publishing the new
    // one so its old listeners/subscriptions cannot linger.
    const old = this.client
    await Promise.resolve()
      .then(() => old.close())
      .then(() => undefined, () => undefined)
    if (this.disposed) return
    this.createClient()
    const client = this.client
    this.currentStatus = { state: 'connecting' }
    try {
      const tools = await this.establish(client)
      if (this.disposed || client !== this.client) {
        await client.close().catch(() => undefined)
        return
      }
      this.currentStatus = { state: 'connected', tools: tools.length }
      this.reconnectAttempts = 0
      this.notifyConnection(true)
      try {
        this.onReconnected?.(tools)
      } catch (error) {
        this.onWarning?.(`mcp-client(${this.name}): OAuth connected but tool registration failed: ${this.safeText(error)}`)
      }
      this.resumePendingTasks()
    } catch (error) {
      if (this.disposed || client !== this.client) return
      await this.closeCurrentClient()
      if (error instanceof OAuthAuthorizationRequiredError) return
      const text = this.safeText(error)
      this.onWarning?.(`mcp-client(${this.name}): OAuth connection attempt failed: ${text}`)
      this.queueReconnect(text)
    }
  }

  /**
   * Explicitly start browser authorization for this server (the `/mcp-connector auth`
   * command). Resolves after the URL is opened and the callback is pending;
   * the background callback/token exchange then reconnects automatically.
   */
  async authorize(): Promise<'authorized' | 'pending'> {
    if (this.oauth === undefined) throw new Error(`mcp-client(${this.name}): OAuth is not configured`)
    if (this.oauthServerUrl === undefined) throw new Error(`mcp-client(${this.name}): OAuth endpoint is not resolved yet`)
    if (this.disposed) throw new Error(`mcp-client(${this.name}): connection is disposed`)
    if (this.oauth.hasPendingAuthorization) throw new Error(`mcp-client(${this.name}): OAuth authorization is already in progress`)
    this.authorizationInProgress = true
    let acquired
    try {
      acquired = await this.oauth.acquireToken(
        this.oauthServerUrl,
        this.lifecycleAbort.signal,
        this.oauthCallbacks(),
        true,
      )
    } catch (error) {
      this.authorizationInProgress = false
      throw error
    }
    if (acquired.kind === 'pending') return 'pending'
    this.authorizationInProgress = false
    await this.connectAfterAuthorization()
    return 'authorized'
  }

  /**
   * Forget saved OAuth credentials (tokens, client registration and discovery
   * state), drop the live authenticated session, and return to the passive
   * `authorizing` state. The next explicit authorization opens a fresh
   * browser flow instead of reusing the cleared grant.
   */
  async clearOAuthCredentials(): Promise<void> {
    if (this.oauth === undefined) throw new Error(`mcp-client(${this.name}): OAuth is not configured`)
    if (this.disposed) throw new Error(`mcp-client(${this.name}): connection is disposed`)
    if (this.oauth.hasPendingAuthorization) throw new Error(`mcp-client(${this.name}): OAuth authorization is already in progress`)
    await this.oauth.clearCredentials()
    if (this.disposed) return
    // Reconnecting after the grant is gone hits establish()'s passive
    // `authorizing` branch without opening a browser.
    await this.reconnectNow()
  }

  /**
   * Connect and list the server's tools. A successful connection installs the
   * automatic reconnect supervisor. An initial failure also enters that same
   * bounded backoff and returns an empty snapshot; the plugin's reconnected
   * callback fills in tools when a retry succeeds.
   */
  async connect(): Promise<Tool[]> {
    try {
      const tools = await this.establish(this.client)
      this.currentStatus = { state: 'connected', tools: tools.length }
      this.notifyConnection(true)
      this.resumePendingTasks()
      return tools
    } catch (error) {
      if (error instanceof OAuthAuthorizationRequiredError) {
        await this.closeCurrentClient()
        return []
      }
      const text = this.safeText(error)
      this.currentStatus = { state: 'failed', error: text }
      await this.closeCurrentClient()
      // Initial failures get the same bounded backoff as lost established
      // connections. Return the empty tool snapshot so the plugin keeps the
      // connection object, registers its resources/commands, and the
      // supervisor can fill tools in when a retry succeeds.
      this.queueReconnect(text)
      return []
    }
  }

  /** Close the current SDK client without disabling the supervisor. */
  private async closeCurrentClient(): Promise<void> {
    const client = this.client
    const closing = Promise.resolve().then(() => client.close()).then(() => undefined, () => undefined)
    this.closingClient = closing
    await closing
  }

  /** Handle an established generation's transport closing or reporting an error. */
  private handleConnectionLoss(client: Client, reason: string): void {
    if (this.disposed || client !== this.client || this.currentStatus.state !== 'connected') return
    const old = client
    void this.closeCurrentClient()
    this.queueReconnect(this.redactor.redact(reason))
  }

  /** Schedule one backoff attempt, or give up after the configured budget. */
  private queueReconnect(error: string): void {
    if (this.disposed) return
    const policy = this.config.reconnect
    if (!policy.enabled) {
      this.currentStatus = { state: 'failed', error: `${error} (automatic reconnect is disabled)` }
      this.notifyConnection(false)
      return
    }
    this.reconnectAttempts += 1
    if (this.reconnectAttempts > policy.maxAttempts) {
      this.currentStatus = { state: 'failed', error: `${error} (gave up after ${policy.maxAttempts} reconnect attempts)` }
      this.notifyConnection(false)
      this.onWarning?.(`mcp-client(${this.name}): gave up reconnecting after ${policy.maxAttempts} attempts: ${error}`)
      return
    }
    const delay = Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** (this.reconnectAttempts - 1))
    this.currentStatus = {
      state: 'reconnecting',
      attempt: this.reconnectAttempts,
      maxAttempts: policy.maxAttempts,
      nextRetryAt: Date.now() + delay,
      lastError: error,
    }
    if (this.reconnectTimer !== undefined) clearTimeout(this.reconnectTimer)
    this.onWarning?.(`mcp-client(${this.name}): reconnecting in ${delay}ms (attempt ${this.reconnectAttempts}/${policy.maxAttempts}): ${error}`)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      void this.runReconnectAttempt()
    }, delay)
    this.reconnectTimer.unref?.()
  }

  /** Create a fresh client/transport generation for one reconnect attempt. */
  private async attemptReconnect(): Promise<void> {
    if (this.disposed) return
    const previous = this.closingClient
    if (previous !== undefined) await previous
    if (this.disposed) return
    this.createClient()
    const client = this.client
    const attempt = this.reconnectAttempts
    this.currentStatus = {
      state: 'reconnecting',
      attempt,
      maxAttempts: this.config.reconnect.maxAttempts,
      lastError: this.currentStatus.state === 'reconnecting' ? this.currentStatus.lastError : 'connection lost',
    }
    try {
      const tools = await this.establish(client)
      if (this.disposed || client !== this.client) {
        await client.close().catch(() => undefined)
        return
      }
      this.currentStatus = { state: 'connected', tools: tools.length }
      this.reconnectAttempts = 0
      this.notifyConnection(true)
      try {
        this.onReconnected?.(tools)
      } catch (error) {
        this.onWarning?.(`mcp-client(${this.name}): reconnect succeeded but tool registration failed: ${this.safeText(error)}`)
      }
      this.resumePendingTasks()
    } catch (error) {
      if (this.disposed || client !== this.client) return
      await this.closeCurrentClient()
      if (error instanceof OAuthAuthorizationRequiredError) return
      const text = this.safeText(error)
      this.onWarning?.(`mcp-client(${this.name}): reconnect attempt ${attempt} failed: ${text}`)
      this.queueReconnect(text)
    }
  }

  /** Whether an error likely came from the connection rather than protocol validation. */
  private looksLikeConnectionFailure(error: unknown): boolean {
    const text = this.safeText(error).toLowerCase()
    return /fetch failed|econn|enotfound|etimedout|eai_again|connection (?:closed|reset|refused|error)|socket|terminated|network|session (?:expired|not found)|http (?:40[14]|50\d)|status: (?:40[14]|50\d)|mcp-session-id|unauthorized|oauth/.test(text)
  }

  /** Wait until a reconnect succeeds, pausing the caller's tool deadline meanwhile. */
  private async recoverAfterDisconnect(error: unknown, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false
    if (this.currentStatus.state === 'connected') {
      if (!this.looksLikeConnectionFailure(error)) return false
      this.handleConnectionLoss(this.client, this.safeText(error))
    }
    if (this.currentStatus.state !== 'reconnecting') return false
    const resumers = [...this.activeRequests].map(request => request.pauseTimeout())
    try {
      const connected = await new Promise<boolean>((resolve) => {
        if (this.currentStatus.state === 'connected') { resolve(true); return }
        if (this.currentStatus.state !== 'reconnecting') { resolve(false); return }
        const wake = (value: boolean): void => {
          this.connectionWaiters.delete(wake)
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        }
        const onAbort = (): void => wake(false)
        this.connectionWaiters.add(wake)
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
      })
      return connected && !signal.aborted
    } finally {
      for (const resume of resumers.reverse()) resume()
    }
  }

  /** Start (or keep) resuming durable tasks for this server after a connection. */
  private resumePendingTasks(): void {
    const store = this.taskStore
    if (store === undefined) return
    for (const record of store.list()) {
      if (record.serverName !== this.name) continue
      if (record.status === 'completed' || record.status === 'failed' || record.status === 'cancelled') continue
      if (this.activeTaskFollowers.has(record.taskId)) continue
      void this.resumeTaskRecord(record, this.lifecycleAbort.signal).catch((error) => {
        if (!this.disposed) {
          this.onWarning?.(`mcp-client(${this.name}): could not resume task ${record.taskId}: ${this.safeText(error)}`)
        }
      })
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
    const settled = new AbortController()
    let timedOut = false
    let cancelledByUser = false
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
      settled: settled.signal,
      cancel: () => {
        if (requestAbort.signal.aborted) return
        cancelledByUser = true
        requestAbort.abort(new Error(`mcp-client(${this.name}): ${description} was cancelled by the user`))
      },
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
      if (cancelledByUser) {
        throw new Error(`mcp-client(${this.name}): ${description} was cancelled by the user`, { cause: error })
      }
      if (timedOut) {
        throw new Error(`mcp-client(${this.name}): ${description} timed out after ${timeoutMs} ms`, { cause: error })
      }
      const text = this.safeText(error)
      if (this.currentStatus.state === 'connected' && this.looksLikeConnectionFailure(error)) {
        this.handleConnectionLoss(this.client, text)
      }
      throw new Error(`mcp-client(${this.name}): ${description} failed: ${text}`, { cause: error })
    } finally {
      clearTimer()
      this.activeRequests.delete(active)
      // A URL-mode waiting panel uses the request lifetime as its stop
      // signal. Aborting it here closes that panel when the request settles,
      // even if the server never sent a completion notification.
      const finished = new Error(`mcp-client(${this.name}): ${description} finished`)
      settled.abort(finished)
      requestAbort.abort(finished)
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
    const requests = [...this.activeRequests]
    const agents = new Map<Agent['id'], Agent>()
    for (const request of requests) {
      if (request.agent !== undefined) agents.set(request.agent.id, request.agent)
    }
    if (agents.size > 1) {
      throw new Error(
        `mcp-client(${this.name}): cannot attribute a legacy elicitation request because requests from `
        + `${agents.size} different agents are in flight`,
      )
    }
    const resumers = requests.map(request => request.pauseTimeout())
    const requestSettled = requests.length === 0
      ? undefined
      : requests.length === 1 ? requests[0]!.settled : AbortSignal.any(requests.map(request => request.settled))
    let resumed = false
    return {
      agent: agents.values().next().value,
      context: {
        acceptedUrls: this.acceptedUrlElicitations,
        waitForElicitationComplete: (elicitationId: string) => this.waitForElicitationComplete(elicitationId),
        cancelRequest: () => {
          for (const request of requests) request.cancel()
        },
        requestSettled,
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

  /** The agent of the single in-flight caller, when attribution is unambiguous. */
  private currentAgent(): Agent | undefined {
    let found: Agent | undefined
    for (const request of this.activeRequests) {
      if (request.agent === undefined) continue
      if (found === undefined) found = request.agent
      else if (found.id !== request.agent.id) return undefined
    }
    return found
  }

  /** Standard-schema validator that accepts either a normal result or a 2026 task handle. */
  private createTaskAwareResultSchema(schemaName: TaskCapableSchemaName): unknown {
    const normal = specTypeSchemas[schemaName] as unknown as {
      '~standard': { validate(value: unknown): { issues?: readonly unknown[]; value?: unknown } | Promise<{ issues?: readonly unknown[]; value?: unknown }> }
    }
    return {
      '~standard': {
        version: 1,
        vendor: 'dsh-mcp-client',
        validate: (value: unknown) => {
          if (isTaskHandleResult(value)) {
            return { value: { kind: 'task', task: { taskId: value.taskId, status: value.status } } }
          }
          const checked = normal['~standard'].validate(value)
          if (checked instanceof Promise) throw new Error('unexpected async spec schema validation')
          if (checked.issues !== undefined) return { issues: checked.issues }
          return { value: { kind: 'result', value: checked.value } }
        },
      },
    }
  }

  /**
   * Install 2026 CreateTaskResult handling for every request method this
   * plugin issues besides tools/call (which uses TasksClientExtension). Typed
   * SDK methods still call `this.request`; overriding that one seam preserves
   * their pagination and response-cache behavior.
   */
  private installTaskAwareRequestDispatch(): void {
    const client = this.client as unknown as {
      request: (...args: any[]) => Promise<any>
      acceptResultType: (method: string, resultType: string) => unknown
    }
    for (const method of Object.keys(TASK_CAPABLE_REQUEST_SCHEMAS)) {
      client.acceptResultType(method, 'task')
    }
    const original = client.request.bind(this.client)
    client.request = (request: { method: string; params?: Record<string, unknown> }, schemaOrOptions?: unknown, maybeOptions?: unknown): Promise<unknown> => {
      const schemaName = TASK_CAPABLE_REQUEST_SCHEMAS[request.method as TaskCapableMethod]
      if (schemaName === undefined || isStandardSchemaLike(schemaOrOptions) || this.client.getProtocolEra() !== 'modern') {
        return original(request, schemaOrOptions, maybeOptions)
      }
      return this.requestTaskAware(original, request, schemaName, schemaOrOptions)
    }
  }

  /** Send one request with a task-aware schema, following any task it returns. */
  private async requestTaskAware(
    original: (...args: any[]) => Promise<any>,
    request: { method: string; params?: Record<string, unknown> },
    schemaName: TaskCapableSchemaName,
    options: unknown,
  ): Promise<unknown> {
    const outcome = await original(
      request,
      this.createTaskAwareResultSchema(schemaName),
      options,
    ) as TaskAwareResult
    if (outcome.kind === 'result') return outcome.value
    const taskId = outcome.task.taskId
    await this.persistTaskState(taskId, request.method, outcome.task.status)
    const signal = (options as { signal?: AbortSignal } | undefined)?.signal ?? this.lifecycleAbort.signal
    const result = await this.followTask(taskId, request.method, this.currentAgent(), signal)
    const checked = (specTypeSchemas[schemaName] as unknown as {
      '~standard': { validate(value: unknown): { issues?: readonly unknown[]; value?: unknown } }
    })['~standard'].validate(result)
    if (checked.issues !== undefined) {
      throw new Error(`mcp-client(${this.name}): task ${taskId} completed with an invalid ${request.method} result`)
    }
    return checked.value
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
      await this.persistTaskState(outcome.task.taskId, rawName, outcome.task.status)
      return await this.followTask(outcome.task.taskId, rawName, agent, options.signal)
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
    await this.persistTaskState(task.taskId, rawName, task.status)
    return await this.followLegacyTask(task, rawName, signal, requestOptions)
  }

  /** Poll tasks/get for a 2025 task; tasks/result delivers input requests and the final result. */
  private async followLegacyTask(
    initialTask: LegacyTask,
    toolName: string,
    signal: AbortSignal,
    requestOptions: { signal: AbortSignal; timeout: number },
    cancelOnError = true,
  ): Promise<CallToolResult> {
    const taskId = initialTask.taskId
    let task = initialTask
    let skipWait = false
    this.activeTaskFollowers.add(taskId)
    try {
      while (true) {
        try {
          if (!skipWait && (task.status === 'input_required' || task.status === 'completed'
            || task.status === 'failed' || task.status === 'cancelled')) {
            await this.persistTaskState(taskId, toolName, task.status)
            // tasks/result blocks until terminal and, while waiting on an
            // input_required task, lets the server send its elicitation requests.
            const result = await this.client.request(
              { method: 'tasks/result', params: { taskId } },
              LegacyTaskResultSchema,
              requestOptions,
            ) as unknown as CallToolResult
            await this.persistTaskState(taskId, toolName, 'completed', { result })
            return result
          }
          if (!skipWait) {
            await this.persistTaskState(taskId, toolName, task.status)
            const seen = this.taskNotificationVersions.get(taskId) ?? 0
            await this.waitForTaskChange(taskId, Math.max(0, task.pollInterval ?? 1_000), signal, seen)
          }
          skipWait = false
          task = await this.client.request(
            { method: 'tasks/get', params: { taskId } },
            LegacyTaskSchema,
            requestOptions,
          )
        } catch (error) {
          if (!await this.recoverAfterDisconnect(error, signal)) throw error
          // Re-fetch the same task immediately on the fresh generation; do
          // not cancel it or treat a transport error as a task failure.
          skipWait = true
        }
      }
    } catch (error) {
      // A dead transport is not a task failure: never try to cancel a task
      // merely because the connection is unavailable. Caller aborts and
      // timeouts still cancel normally while connected.
      if (cancelOnError && this.currentStatus.state === 'connected') this.cancelLegacyTask(taskId)
      throw error
    } finally {
      this.activeTaskFollowers.delete(taskId)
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

  /**
   * 2025-11-25 tasks/list (paginated). Returns undefined when the negotiated
   * protocol or the server does not declare tasks.list; an empty array is a
   * valid empty page set.
   */
  async listLegacyTasks(signal: AbortSignal): Promise<LegacyTask[] | undefined> {
    if (this.client.getProtocolEra() !== 'legacy') return undefined
    const capabilities = this.client.getServerCapabilities() as { tasks?: { list?: unknown } } | undefined
    if (capabilities?.tasks?.list === undefined) return undefined
    return await this.runRequest(signal, 'tasks/list', undefined, async (options) => {
      const all: LegacyTask[] = []
      const seenCursors = new Set<string>()
      let cursor: string | undefined
      for (let page = 0; page < 64; page += 1) {
        const result = await this.client.request(
          { method: 'tasks/list', params: cursor === undefined ? {} : { cursor } },
          LegacyTaskListResultSchema,
          options,
        )
        all.push(...result.tasks)
        if (result.nextCursor === undefined) return all
        if (seenCursors.has(result.nextCursor)) {
          throw new Error(`tasks/list returned a repeated cursor ${JSON.stringify(result.nextCursor)}`)
        }
        seenCursors.add(result.nextCursor)
        cursor = result.nextCursor
      }
      throw new Error('tasks/list exceeded 64 pages')
    })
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

  /** Persist the latest observed state for a task, retaining its original creation time. */
  private async persistTaskState(
    taskId: string,
    toolName: string,
    status: TaskRecord['status'],
    detail: { result?: unknown; error?: string; answeredInputKeys?: string[] } = {},
  ): Promise<void> {
    const store = this.taskStore
    if (store === undefined) return
    const key = taskRecordKey(this.name, taskId)
    const existing = store.get(key)
    const now = new Date().toISOString()
    const record: TaskRecord = {
      key,
      serverName: this.name,
      taskId,
      era: existing?.era ?? (this.client.getProtocolEra() === 'legacy' ? 'legacy' : 'modern'),
      toolName: existing?.toolName ?? toolName,
      status,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    const result = detail.result ?? existing?.result
    if (result !== undefined) record.result = result
    const error = detail.error ?? existing?.error
    if (error !== undefined) record.error = error
    const answeredInputKeys = detail.answeredInputKeys ?? existing?.answeredInputKeys
    if (answeredInputKeys !== undefined) record.answeredInputKeys = answeredInputKeys
    try {
      await store.set(record)
    } catch (error) {
      this.onWarning?.(`mcp-client(${this.name}): could not persist task ${taskId}: ${this.safeText(error)}`)
    }
  }

  /** Bump the task's notification version and wake any poll loop sleeping on it. */
  private noteTaskNotification(taskId: string): void {
    this.taskNotificationVersions.set(taskId, (this.taskNotificationVersions.get(taskId) ?? 0) + 1)
    const waiters = this.taskNotificationWaiters.get(taskId)
    if (waiters === undefined) return
    this.taskNotificationWaiters.delete(taskId)
    for (const wake of [...waiters]) wake()
  }

  /** Sleep for at most `ms`, but wake early when a task notification arrives. */
  private waitForTaskChange(taskId: string, ms: number, signal: AbortSignal, seenVersion: number): Promise<void> {
    if (signal.aborted) return Promise.reject(signal.reason)
    if ((this.taskNotificationVersions.get(taskId) ?? 0) !== seenVersion) return Promise.resolve()
    return new Promise((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        const waiters = this.taskNotificationWaiters.get(taskId)
        if (waiters !== undefined) {
          waiters.delete(wake)
          if (waiters.size === 0) this.taskNotificationWaiters.delete(taskId)
        }
      }
      const wake = (): void => {
        if (settled) return
        settled = true
        cleanup()
        resolve()
      }
      const onAbort = (): void => {
        if (settled) return
        settled = true
        cleanup()
        reject(signal.reason)
      }
      let waiters = this.taskNotificationWaiters.get(taskId)
      if (waiters === undefined) {
        waiters = new Set()
        this.taskNotificationWaiters.set(taskId, waiters)
      }
      waiters.add(wake)
      timer = setTimeout(wake, Math.min(2_147_483_647, Math.max(0, ms)))
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
  }

  /**
   * Opt this task into 2026 `notifications/tasks` by opening a taskIds-scoped
   * subscriptions/listen stream. Failure is non-fatal: polling remains the
   * fallback (and notifications are only a wakeup signal, never trusted as
   * the final snapshot).
   */
  private startTaskSubscription(taskId: string, signal: AbortSignal): { close(): Promise<void> } {
    if (this.client.getProtocolEra() !== 'modern') return { close: async () => undefined }
    const closeAbort = new AbortController()
    const listenSignal = AbortSignal.any([signal, closeAbort.signal])
    let closed = false
    let subscription: { close(): Promise<void> } | undefined
    void this.client.listen({ taskIds: [taskId] } as never, { signal: listenSignal }).then((opened) => {
      if (closed) {
        void opened.close().catch(() => undefined)
        return
      }
      subscription = opened
    }).catch(() => undefined)
    return {
      close: async () => {
        closed = true
        closeAbort.abort()
        if (subscription === undefined) return
        const opened = subscription
        subscription = undefined
        await opened.close().catch(() => undefined)
      },
    }
  }

  /**
   * Reattach to a persisted task after restart. Unlike a live tool call this
   * path has no tool-call deadline and never sends tasks/cancel on shutdown;
   * it keeps waiting for the server task to settle. The normal follow loops
   * do the actual poll/result/input work and update the durable record.
   */
  async resumeTaskRecord(record: TaskRecord, signal: AbortSignal): Promise<void> {
    if (record.status === 'completed' || record.status === 'failed' || record.status === 'cancelled') return
    if (this.activeTaskFollowers.has(record.taskId) || this.resumingTasks.has(record.taskId)) return
    if (this.currentStatus.state !== 'connected') {
      throw new Error(`mcp-client(${this.name}): cannot resume task ${record.taskId}: server is not connected`)
    }
    if (this.client.getProtocolEra() !== record.era) {
      throw new Error(`mcp-client(${this.name}): cannot resume task ${record.taskId}: protocol era changed`)
    }
    this.resumingTasks.add(record.taskId)
    try {
      if (record.era === 'modern') {
        await this.followTask(record.taskId, record.toolName, undefined, signal, false)
        return
      }
      const task = await this.client.request(
        { method: 'tasks/get', params: { taskId: record.taskId } },
        LegacyTaskSchema,
        { signal, timeout: SDK_TIMEOUT_DISABLED_MS },
      )
      await this.followLegacyTask(
        task,
        record.toolName,
        signal,
        { signal, timeout: SDK_TIMEOUT_DISABLED_MS },
        false,
      )
    } finally {
      this.resumingTasks.delete(record.taskId)
    }
  }

  /**
   * Poll a task until it is terminal. input_required prompts go through the
   * same userQuestions callback; failed/cancelled task states fail the tool
   * call. Caller abort and tool deadlines attempt tasks/cancel.
   */
  private async followTask(
    taskId: string,
    toolName: string,
    agent: Agent | undefined,
    signal: AbortSignal,
    cancelOnError = true,
  ): Promise<CallToolResult> {
    const answered = new Set(
      this.taskStore?.get(taskRecordKey(this.name, taskId))?.answeredInputKeys ?? [],
    )
    let subscription = this.startTaskSubscription(taskId, signal)
    let terminal: DetailedTask | undefined
    this.activeTaskFollowers.add(taskId)
    try {
      for (;;) {
        try {
          const seen = this.taskNotificationVersions.get(taskId) ?? 0
          const task = await this.tasks.get(taskId, {
            signal,
            timeout: SDK_TIMEOUT_DISABLED_MS,
          })
          if (task.status === 'input_required') {
            await this.answerTaskInputs(task, answered, agent, signal)
            await this.persistTaskState(taskId, toolName, task.status, {
              answeredInputKeys: [...answered],
            })
          }
          if (task.status === 'completed') {
            await this.persistTaskState(taskId, toolName, 'completed', { result: task.result })
            terminal = task
            break
          }
          if (task.status === 'failed') {
            await this.persistTaskState(taskId, toolName, 'failed', { error: JSON.stringify(task.error) })
            terminal = task
            break
          }
          if (task.status === 'cancelled') {
            await this.persistTaskState(taskId, toolName, 'cancelled', { error: 'cancelled' })
            terminal = task
            break
          }
          await this.persistTaskState(taskId, toolName, task.status)
          await this.waitForTaskChange(taskId, task.pollIntervalMs ?? 1_000, signal, seen)
        } catch (error) {
          if (!await this.recoverAfterDisconnect(error, signal)) throw error
          // The old generation's subscription died with it. Re-open the
          // taskIds subscription on the new generation when supported, then
          // continue tasks/get from the same taskId.
          await subscription.close()
          subscription = this.startTaskSubscription(taskId, signal)
        }
      }
    } catch (error) {
      // The wait was interrupted (caller abort/deadline) or an input could
      // not be answered. Ask the server to cancel, best effort — but a
      // disconnected transport is not a task failure and must stay resumable.
      if (cancelOnError && this.currentStatus.state === 'connected') this.cancelTask(taskId)
      throw error
    } finally {
      this.activeTaskFollowers.delete(taskId)
      await subscription.close()
      this.taskNotificationVersions.delete(taskId)
      this.taskNotificationWaiters.delete(taskId)
    }

    if (terminal === undefined) throw new Error(`task ${taskId} produced no terminal state`)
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

  /** List every resource advertised by the server (the SDK aggregates pages). */
  async listResources(signal: AbortSignal, agent?: Agent): Promise<ListResourcesResult['resources']> {
    const result = await this.requestResource({ method: 'resources/list' }, signal, agent) as ListResourcesResult
    return result.resources
  }

  /** List every resource template advertised by the server (the SDK aggregates pages). */
  async listResourceTemplates(signal: AbortSignal, agent?: Agent): Promise<ListResourceTemplatesResult['resourceTemplates']> {
    const result = await this.requestResource({ method: 'resources/templates/list' }, signal, agent) as ListResourceTemplatesResult
    return result.resourceTemplates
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
    this.disposed = true
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    this.oauth?.dispose()
    this.lifecycleAbort.abort(new Error('connection disposed'))
    if (this.currentStatus.state === 'connected' || this.currentStatus.state === 'connecting'
      || this.currentStatus.state === 'reconnecting' || this.currentStatus.state === 'authorizing') {
      this.currentStatus = { state: 'failed', error: 'connection closed' }
    }
    this.notifyConnection(false)
    this.closing = Promise.resolve()
      .then(() => this.client.close())
      .then(() => undefined, () => undefined)
    return this.closing
  }
}
