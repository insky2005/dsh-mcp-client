/**
 * One MCP server session: SDK client generation, transport, reconnect,
 * request deadlines/cancellation, discovery, elicitation correlation, Tasks and
 * OAuth. It is host-neutral and communicates only through explicit options.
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
  InsufficientScopeError,
  RELATED_TASK_META_KEY,
  type ListPromptsResult,
  type ListResourcesResult,
  type ListResourceTemplatesResult,
  type Tool,
  type Transport,
  UrlElicitationRequiredError,
} from '@modelcontextprotocol/client'
import { TasksClientExtension, type DetailedTask } from '@modelcontextprotocol/client/ext/tasks'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { DEFAULT_RECONNECT_CONFIG, type McpServerConfig } from './config.js'
import { describeError } from './errors.js'
import { LegacyCallToolResponseSchema, LegacyTaskListResultSchema, LegacyTaskResultSchema, LegacyTaskSchema, type LegacyTask } from './legacy-tasks.js'
import { taskRecordKey, type TaskRecord, type TaskRecordStore } from './task-record.js'
import { z } from 'zod'
import type { ConnectionState } from './connection-state.js'
import { SecretRedactor } from './redactor.js'
import { CORE_VERSION } from './version.js'
import { RequestLifecycle } from './request-lifecycle.js'
import { reconnectDelayMs } from './reconnect.js'
import { McpOAuth, type OAuthCallbacks } from './oauth.js'
import { openExternalUrl } from './url-open.js'

export type McpResourceRequest =
  | { method: 'resources/list' | 'resources/templates/list'; cursor?: string }
  | { method: 'resources/read'; uri: string }

export interface McpResourceExecutionContext {
  signal: AbortSignal
  context?: RequestContext
}

export interface McpResourceProvider {
  request(request: McpResourceRequest, exec: McpResourceExecutionContext): Promise<unknown>
}

type ResourceResult = Awaited<ReturnType<McpResourceProvider['request']>>

/** Maximum SDK input-required retry rounds for one MCP request. */
const MAX_INPUT_REQUIRED_ROUNDS = 10

/** A per-request timeout large enough that the plugin's own timer is the only deadline. */
const SDK_TIMEOUT_DISABLED_MS = 2_147_483_647

/** Custom notification schemas for both Tasks vocabularies: only taskId is needed to wake polling. */
const TaskNotificationParamsSchema = z.object({ taskId: z.string() }).passthrough()

/**
 * The 2025-11-25 legacy Tasks capability lives on the top-level
 * `capabilities.tasks`; the 2026-07-28 Tasks extension is advertised only as
 * `capabilities.extensions['io.modelcontextprotocol/tasks']`. Advertise the
 * legacy field only during the 2025 `initialize` handshake (and on a legacy
 * connection); never on 2026-07-28 requests, including the server/discover
 * probe. Both eras share one Client capability object, so this is an
 * enumerable accessor read when the SDK serializes each request envelope.
 */
function scopeLegacyTasksCapability(client: Client): void {
  const capabilities = (client as unknown as { _capabilities?: Record<string, unknown> })._capabilities
  const legacyTasks = capabilities?.tasks
  if (capabilities === undefined || legacyTasks === undefined) return
  Object.defineProperty(capabilities, 'tasks', {
    enumerable: true,
    configurable: true,
    get: () => {
      if (client.getProtocolEra() === 'modern') return undefined
      if (client.getProtocolEra() === 'legacy') return legacyTasks
      // Before negotiation the SDK has no transport attached: this is the
      // server/discover probe, which must carry only the modern envelope.
      // Inside the fallback initialize handshake the negotiated version is
      // still unset, but the transport is attached, so legacy clients still
      // receive the legacy Tasks capability.
      return (client as unknown as { _transport?: unknown })._transport === undefined ? undefined : legacyTasks
    },
  })
}

/** Raised when a passive connection needs an explicit browser authorization. */
export class OAuthAuthorizationRequiredError extends Error {
  constructor() {
    super('OAuth authorization is required')
    this.name = 'OAuthAuthorizationRequiredError'
  }
}

export interface RequestContext {
  /** Stable identifier used only to disambiguate concurrent host requests. */
  readonly id: string
}

export interface McpSessionEvents {
  /** Fired after a successful reconnect or fresh OAuth connection, with the fresh tools snapshot. */
  onReconnected?: (tools: Tool[]) => void
}

export interface McpSessionClientInfo {
  name: string
  version: string
}

/** Optional host integrations supplied to one core session. */
export interface McpSessionOptions {
  /** Answer one MCP elicitation form. Omitting it means no elicitation capability is declared. */
  elicit?: (
    request: ElicitRequest,
    signal: AbortSignal,
    context: RequestContext | undefined,
    elicitation: ElicitationContext,
  ) => Promise<ElicitResult>
  /** SDK list-changed handlers supplied by a host that owns its registration surface. */
  listChanged?: ClientOptions['listChanged']
  /** Durable task records; when omitted, task progress is only kept in memory. */
  taskStore?: TaskRecordStore
  /** Non-fatal diagnostics (for example a failed task-record write). */
  onWarning?: (message: string) => void
  /** Resolve a fresh, fully-expanded server config before every connection attempt. */
  resolveConfig?: (signal: AbortSignal, secrets: { remember(value: string | undefined): void }) => Promise<McpServerConfig | { config: McpServerConfig; secrets?: readonly string[] }>
  /** Identity reported to MCP servers during the handshake. */
  clientInfo?: McpSessionClientInfo
  /** Called after a successful reconnect. */
  onReconnected?: (tools: Tool[]) => void
  /** Structured event hooks for embedders. */
  events?: McpSessionEvents
  /** OAuth owner for a Streamable HTTP server, when configured. */
  oauth?: McpOAuth
  /** Browser opener used for OAuth authorization; overridable in tests/hosts. */
  openAuthorizationUrl?: (url: string) => Promise<void>
  /** Optional host wording for the passive OAuth-required status. */
  authorizationRequiredHint?: (serverName: string) => string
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
  context?: RequestContext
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
export function createTransport(config: McpServerConfig, authProvider?: AuthProvider): Transport {
  switch (config.transport) {
    case 'stdio':
      return new StdioClientTransport({
        command: config.command,
        args: config.args,
        // The host supplies the complete environment; Core does not inherit the
        // parent process environment implicitly.
        env: config.env,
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
export class McpSession {
  readonly name: string
  readonly config: McpServerConfig
  /** Host-neutral resource operations for this session. */
  readonly resources: McpResourceProvider

  private client!: Client
  private transport!: Transport
  private currentStatus: ConnectionState = { state: 'connecting' }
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
  private readonly elicit?: NonNullable<McpSessionOptions['elicit']>
  private tasks!: TasksClientExtension
  private readonly taskStore?: TaskRecordStore
  private readonly onWarning?: (message: string) => void
  private readonly taskNotificationVersions = new Map<string, number>()
  private readonly taskNotificationWaiters = new Map<string, Set<() => void>>()
  private readonly lifecycleAbort = new AbortController()
  private readonly redactor = new SecretRedactor()
  private readonly clientOptions: Pick<McpSessionOptions, 'elicit' | 'listChanged'>
  private readonly clientInfo: McpSessionClientInfo
  private readonly resolveConfig: NonNullable<McpSessionOptions['resolveConfig']>
  private readonly events: McpSessionEvents
  private closingClient: Promise<void> | undefined
  private readonly onReconnected?: (tools: Tool[]) => void
  private readonly oauth?: McpOAuth
  private oauthServerUrl?: string
  private readonly openAuthorizationUrl?: (url: string) => Promise<void>
  private readonly authorizationRequiredHint?: (serverName: string) => string
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private reconnectAttempts = 0
  private reconnectAttemptPromise: Promise<void> | undefined
  private reconnectNowPromise: Promise<void> | undefined
  private authorizationInProgress = false
  private disposed = false
  private readonly connectionWaiters = new Set<(connected: boolean) => void>()
  private readonly activeTaskFollowers = new Set<string>()
  private readonly resumingTasks = new Set<string>()

  constructor(name: string, config: McpServerConfig, options: McpSessionOptions = {}) {
    this.name = name
    this.config = { ...config, reconnect: { ...DEFAULT_RECONNECT_CONFIG, ...(config.reconnect ?? {}) } }
    this.clientInfo = options.clientInfo ?? { name: 'mcp-client-core', version: CORE_VERSION }
    this.resolveConfig = options.resolveConfig ?? (async () => this.config)
    this.events = options.events ?? {}
    this.onReconnected = options.onReconnected ?? this.events.onReconnected
    this.clientOptions = {
      ...options.elicit === undefined ? {} : { elicit: options.elicit },
      ...options.listChanged === undefined ? {} : { listChanged: options.listChanged },
    }
    this.oauth = options.oauth
    this.openAuthorizationUrl = options.openAuthorizationUrl
    this.authorizationRequiredHint = options.authorizationRequiredHint
    this.oauth?.setSecretSink(value => { this.redactor.remember(value) })
    this.elicit = options.elicit
    this.taskStore = options.taskStore
    this.onWarning = options.onWarning
    this.createClient()

    this.resources = {
      request: (request, exec) => this.requestResource(request, exec.signal, exec.context),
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
      { name: this.clientInfo.name, version: this.clientInfo.version },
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
    scopeLegacyTasksCapability(current)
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
        const { requestContext, resume, context, extendTimeout } = this.beginElicitation()
        try {
          const result = await elicit(request, ctx.mcpReq.signal, requestContext, context)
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
      // A 403 insufficient_scope is an authorization challenge, not a lost
      // connection: leave the live client alone so runRequest can start the
      // scope step-up and retry the rejected operation on the same connection.
      if (error instanceof InsufficientScopeError) return
      // HTTP transports report network and stream failures through onerror,
      // not necessarily onclose. Treat an established generation's transport
      // error as a lost connection and let requests/tasks resume on the next.
      this.handleConnectionLoss(current, `connection error: ${describeError(error)}`)
    }
  }

  /** Latest connection state of this session. */
  get status(): ConnectionState {
    return this.currentStatus
  }

  /** Update the tool count after a list change. */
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
   * from the host's credential store on every request, so no disruptive reconnect is needed;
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
    const supplied = await this.resolveConfig(this.lifecycleAbort.signal, this.redactor)
    const resolved = 'config' in supplied ? supplied.config : supplied
    if ('secrets' in supplied) for (const secret of supplied.secrets ?? []) this.redactor.remember(secret)
    let authProvider: AuthProvider | undefined
    if (resolved.transport === 'streamable-http' && this.oauth !== undefined) {
      this.oauthServerUrl = resolved.url
      // Connections never open the browser passively. Reuse an unexpired
      // access token or refresh it; an unrefreshable grant waits for the user
      const token = await this.oauth.tryAccessToken(resolved.url, this.lifecycleAbort.signal)
      if (token === undefined) {
        this.currentStatus = {
          state: 'authorizing',
          lastError: this.authorizationRequiredHint?.(this.name) ?? 'OAuth authorization is required',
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
    // explicit authorization path). Close that client before publishing the new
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
   * Explicitly start browser authorization for this server (the explicit auth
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
    const delay = reconnectDelayMs(this.reconnectAttempts, policy)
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
    requestContext: RequestContext | undefined,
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
    const lifecycle = new RequestLifecycle({
      timeoutMs,
      timedOutMessage: `mcp-client(${this.name}): ${description} timed out after ${timeoutMs} ms`,
      cancelledMessage: `mcp-client(${this.name}): ${description} was cancelled by the user`,
      finishedMessage: `mcp-client(${this.name}): ${description} finished`,
    })
    const active: ActiveRequest = {
      ...requestContext === undefined ? {} : { context: requestContext },
      extendTimeout: ms => lifecycle.extendTimeout(ms),
      settled: lifecycle.settled.signal,
      cancel: () => lifecycle.cancel(),
      pauseTimeout: () => lifecycle.pauseTimeout(),
    }
    this.activeRequests.add(active)

    const combined = AbortSignal.any([signal, lifecycle.requestAbort.signal])
    const options = {
      signal: combined,
      // The timer above is the plugin's deadline. Give the SDK a far-away
      // per-request timeout so its timer cannot count time a user spends
      // answering an elicitation request.
      timeout: SDK_TIMEOUT_DISABLED_MS,
    }

    let retriedScopeStepUp = false
    let retriedUrlElicitation = false
    try {
      for (;;) {
        try {
          return await run(options)
        } catch (error) {
          if (signal.aborted) {
            throw new Error(`mcp-client(${this.name}): ${description} was cancelled`, { cause: signal.reason })
          }
          if (lifecycle.cancelledByUser) {
            throw new Error(`mcp-client(${this.name}): ${description} was cancelled by the user`, { cause: error })
          }
          if (lifecycle.timedOut) {
            throw new Error(`mcp-client(${this.name}): ${description} timed out after ${timeoutMs} ms`, { cause: error })
          }

          // 2026-07-28 (SEP-2350): a 403 insufficient_scope challenge may
          // widen the scope set. Refresh cannot widen scopes, so run one
          // interactive step-up authorization and retry the original
          // operation after the fresh connection is established.
          if (!retriedScopeStepUp && error instanceof InsufficientScopeError) {
            retriedScopeStepUp = true
            if (await this.stepUpInsufficientScope(error, active, combined)) continue
          }

          // 2025-11-25 legacy: -32042 carries the URL elicitations that must
          // complete before the original request can be retried. Ask through
          // the same elicitation UI, wait for the completion notification,
          // then retry once.
          if (!retriedUrlElicitation && error instanceof UrlElicitationRequiredError) {
            retriedUrlElicitation = true
            if (await this.answerUrlElicitationRequired(error, active, requestContext, combined)) continue
          }

          if (signal.aborted) {
            throw new Error(`mcp-client(${this.name}): ${description} was cancelled`, { cause: signal.reason })
          }
          if (lifecycle.cancelledByUser) {
            throw new Error(`mcp-client(${this.name}): ${description} was cancelled by the user`, { cause: error })
          }
          if (lifecycle.timedOut) {
            throw new Error(`mcp-client(${this.name}): ${description} timed out after ${timeoutMs} ms`, { cause: error })
          }
          const text = this.safeText(error)
          if (this.currentStatus.state === 'connected' && this.looksLikeConnectionFailure(error)) {
            this.handleConnectionLoss(this.client, text)
          }
          throw new Error(`mcp-client(${this.name}): ${description} failed: ${text}`, { cause: error })
        }
      }
    } finally {
      this.activeRequests.delete(active)
      // A URL-mode waiting panel uses the request lifetime as its stop
      // signal. Aborting it here closes that panel when the request settles,
      // even if the server never sent a completion notification.
      lifecycle.dispose()
      if (this.activeRequests.size === 0) {
        this.acceptedUrlElicitations.clear()
        this.completedElicitationIds.clear()
        this.elicitationCompletionWaiters.clear()
      }
    }
  }

  /**
   * Handle a 2026-07-28 403 insufficient_scope challenge (SEP-2350). Add the
   * challenged scopes to the requested scope union, run the interactive
   * authorization (browser), wait for the reconnected client, and let the
   * caller retry the original operation once on that fresh connection.
   */
  private async stepUpInsufficientScope(
    error: InsufficientScopeError,
    active: ActiveRequest,
    signal: AbortSignal,
  ): Promise<boolean> {
    const requiredScope = error.requiredScope?.trim()
    if (requiredScope === undefined || requiredScope === '') return false
    if (this.oauth === undefined || this.oauthServerUrl === undefined) return false
    if (this.disposed || signal.aborted) return false
    this.onWarning?.(
      `mcp-client(${this.name}): server requires more OAuth scope (${requiredScope}); starting step-up authorization`,
    )
    const resumeTimeout = active.pauseTimeout()
    try {
      await this.oauth.addChallengeScope(this.oauthServerUrl, requiredScope)
      if (!this.oauth.hasPendingAuthorization && !this.authorizationInProgress) {
        await this.authorize()
      }
      return await this.waitForStepUpConnection(signal)
    } catch (error) {
      this.onWarning?.(`mcp-client(${this.name}): OAuth step-up authorization failed: ${this.safeText(error)}`)
      return false
    } finally {
      resumeTimeout()
    }
  }

  /** Wait until a step-up authorization yields a connected fresh generation. */
  private waitForStepUpConnection(signal: AbortSignal): Promise<boolean> {
    if (this.currentStatus.state === 'connected') return Promise.resolve(true)
    if (this.disposed || this.currentStatus.state === 'failed') return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (value: boolean): void => {
        if (settled) return
        settled = true
        this.connectionWaiters.delete(wake)
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const wake = (connected: boolean): void => {
        if (connected) finish(true)
        else if (this.disposed || this.currentStatus.state === 'failed') finish(false)
      }
      const onAbort = (): void => finish(false)
      this.connectionWaiters.add(wake)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
  }

  /**
   * Handle a 2025-11-25 URLElicitationRequiredError (-32042). The server
   * returns URL-mode elicitations in the error data; after the user consents,
   * wait for `notifications/elicitation/complete`, then retry the request once.
   */
  private async answerUrlElicitationRequired(
    error: UrlElicitationRequiredError,
    active: ActiveRequest,
    requestContext: RequestContext | undefined,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (this.client.getProtocolEra() !== 'legacy' || this.elicit === undefined) return false
    if (this.currentStatus.state !== 'connected') return false
    const elicitations = error.elicitations
    if (!Array.isArray(elicitations) || elicitations.length === 0) return false
    if (elicitations.some(item => item.mode !== 'url' || typeof item.elicitationId !== 'string')) return false

    const resumeTimeout = active.pauseTimeout()
    const context: ElicitationContext = {
      acceptedUrls: this.acceptedUrlElicitations,
      waitForElicitationComplete: id => this.waitForElicitationComplete(id),
      cancelRequest: () => active.cancel(),
      requestSettled: active.settled,
    }
    try {
      for (const params of elicitations) {
        const result = await this.elicit(
          { method: 'elicitation/create', params } as ElicitRequest,
          signal,
          requestContext,
          context,
        )
        if (result.action !== 'accept') return false
      }
      await this.waitForUrlElicitationCompletions(
        [...new Set(elicitations.map(item => item.elicitationId))],
        signal,
      )
      return true
    } catch (error) {
      if (signal.aborted) return false
      this.onWarning?.(
        `mcp-client(${this.name}): URL elicitation required by the server did not complete: ${this.safeText(error)}`,
      )
      return false
    } finally {
      resumeTimeout()
    }
  }

  /** Wait for 2025-11-25 completion notifications, bounded by the elicitation budget. */
  private async waitForUrlElicitationCompletions(ids: string[], signal: AbortSignal): Promise<void> {
    if (ids.length === 0) return
    const done = Promise.all(ids.map(id => this.waitForElicitationComplete(id)))
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const cleanup = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
      }
      const finish = (fn: () => void): void => {
        if (settled) return
        settled = true
        cleanup()
        fn()
      }
      const onAbort = (): void => finish(() => reject(new Error('URL elicitation was cancelled')))
      const timer = setTimeout(() => finish(() => reject(
        new Error(`URL elicitation did not complete within ${this.config.elicitationTimeoutMs} ms`),
      )), Math.min(2_147_483_647, this.config.elicitationTimeoutMs))
      timer.unref?.()
      signal.addEventListener('abort', onAbort, { once: true })
      void done.then(() => finish(resolve), error => finish(() => reject(error)))
      if (signal.aborted) onAbort()
    })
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
   * the user answers, and resolve the single calling request context (legacy requests
   * have no protocol-level request correlation). Refuse to guess when
   * concurrent requests belong to different request contexts.
   */
  private beginElicitation(): {
    requestContext: RequestContext | undefined
    resume: () => void
    context: ElicitationContext
    extendTimeout: (ms: number) => void
  } {
    const requests = [...this.activeRequests]
    const requestContexts = new Map<RequestContext['id'], RequestContext>()
    for (const request of requests) {
      if (request.context !== undefined) requestContexts.set(request.context.id, request.context)
    }
    if (requestContexts.size > 1) {
      throw new Error(
        `mcp-client(${this.name}): cannot attribute a legacy elicitation request because requests from `
        + `${requestContexts.size} different request contexts are in flight`,
      )
    }
    const resumers = requests.map(request => request.pauseTimeout())
    const requestSettled = requests.length === 0
      ? undefined
      : requests.length === 1 ? requests[0]!.settled : AbortSignal.any(requests.map(request => request.settled))
    let resumed = false
    return {
      requestContext: requestContexts.values().next().value,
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

  /** The request context of the single in-flight caller, when attribution is unambiguous. */
  private currentRequestContext(): RequestContext | undefined {
    let found: RequestContext | undefined
    for (const request of this.activeRequests) {
      if (request.context === undefined) continue
      if (found === undefined) found = request.context
      else if (found.id !== request.context.id) return undefined
    }
    return found
  }

  /**
   * Forward one `tools/call`, combining the caller's cancellation with a
   * per-call timeout. Errors always name the server and upstream tool.
   */
  async callTool(
    rawName: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    requestContext?: RequestContext,
    taskSupport?: 'required' | 'optional' | 'forbidden',
  ): Promise<unknown> {
    return await this.runRequest(signal, `tool "${rawName}"`, requestContext, async options => {
      if (this.useLegacyTaskSupport(taskSupport)) {
        return await this.callLegacyTask(rawName, args, options.signal, options)
      }
      const outcome = await this.tasks.callTool({ name: rawName, arguments: args }, options)
      if (outcome.kind === 'result') return outcome.result
      await this.persistTaskState(outcome.task.taskId, rawName, outcome.task.status)
      return await this.followTask(outcome.task.taskId, rawName, requestContext, options.signal)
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
   * Answer a task's outstanding inputRequests through the same elicitation
   * callback as the MRTR elicitation path and the same top-level request
   * context (accepted URLs, completion notifications, paused deadlines).
   */
  private async answerTaskInputs(
    task: Extract<DetailedTask, { status: 'input_required' }>,
    answered: Set<string>,
    requestContext: RequestContext | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const elicit = this.elicit
    if (elicit === undefined) {
      throw new Error(`mcp-client(${this.name}): task ${task.taskId} requests input, but no elicitation handler is available`)
    }

    const responses: Record<string, ElicitResult> = {}
    for (const [key, request] of Object.entries(task.inputRequests)) {
      if (answered.has(key)) continue
      if (request.method !== 'elicitation/create') {
        throw new Error(`mcp-client(${this.name}): task ${task.taskId} requests unsupported input method ${JSON.stringify(request.method)}`)
      }
      const lease = this.beginElicitation()
      try {
        const result = await elicit(request as ElicitRequest, signal, requestContext ?? lease.requestContext, lease.context)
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
    requestContext: RequestContext | undefined,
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
            await this.answerTaskInputs(task, answered, requestContext, signal)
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
    requestContext?: RequestContext,
  ): Promise<ResourceResult> {
    const label = request.method === 'resources/read'
      ? `resource request "${request.method}" for ${JSON.stringify(request.uri)}`
      : `resource request "${request.method}"`

    return await this.runRequest(signal, label, requestContext, async (options) => {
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
  async listResources(signal: AbortSignal, requestContext?: RequestContext): Promise<ListResourcesResult['resources']> {
    const result = await this.requestResource({ method: 'resources/list' }, signal, requestContext) as ListResourcesResult
    return result.resources
  }

  /** List every resource template advertised by the server (the SDK aggregates pages). */
  async listResourceTemplates(signal: AbortSignal, requestContext?: RequestContext): Promise<ListResourceTemplatesResult['resourceTemplates']> {
    const result = await this.requestResource({ method: 'resources/templates/list' }, signal, requestContext) as ListResourceTemplatesResult
    return result.resourceTemplates
  }

  /** List every prompt advertised by the server (the SDK aggregates pages). */
  async listPrompts(signal: AbortSignal, requestContext?: RequestContext): Promise<ListPromptsResult['prompts']> {
    return await this.runRequest(signal, 'prompt list request', requestContext, async (options) => {
      if (this.client.getServerCapabilities()?.prompts === undefined) return []
      return (await this.client.listPrompts(undefined, options)).prompts
    })
  }

  /** Fetch one prompt, forwarding string arguments unchanged. */
  async getPrompt(
    rawName: string,
    args: Record<string, string> | undefined,
    signal: AbortSignal,
    requestContext?: RequestContext,
  ): Promise<GetPromptResult> {
    return await this.runRequest(signal, `prompt ${JSON.stringify(rawName)}`, requestContext, options =>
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
