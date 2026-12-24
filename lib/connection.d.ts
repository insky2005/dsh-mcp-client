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
import { type AuthProvider, type ClientOptions, type ElicitRequest, type ElicitResult, type GetPromptResult, type ListPromptsResult, type ListResourcesResult, type ListResourceTemplatesResult, type Tool, type Transport } from '@modelcontextprotocol/client';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { McpResourceProvider } from '@deepseek-ai/dsh-mcp-resources';
import { type ServerConfig } from './config.js';
import { type LegacyTask } from './legacy-tasks.js';
import { type TaskRecord, type TaskRecordStore } from './task-store.js';
import type { ServerState } from './status.js';
import { type CredentialResolver } from './templates.js';
import { McpOAuth } from './oauth.js';
/** Raised when a passive connection needs an explicit browser authorization. */
export declare class OAuthAuthorizationRequiredError extends Error {
    constructor();
}
/** Optional callbacks supplied by the plugin context. */
export interface McpConnectionOptions {
    /**
     * Answer one MCP elicitation form. When omitted, the client does not
     * declare the elicitation capability and the SDK cannot fulfil
     * `input_required` elicitation requests.
     */
    elicit?: (request: ElicitRequest, signal: AbortSignal, agent: Agent | undefined, context: ElicitationContext) => Promise<ElicitResult>;
    /**
     * SDK list-changed handlers. Supplying them also opts into the 2026
     * subscriptions/listen stream (the SDK auto-opens it from the server's
     * listChanged capabilities) and registers the legacy notification handlers.
     */
    listChanged?: ClientOptions['listChanged'];
    /** Durable task records; when omitted, task progress is only kept in memory. */
    taskStore?: TaskRecordStore;
    /** Non-fatal diagnostics (for example a failed task-record write). */
    onWarning?: (message: string) => void;
    /** Resolves credential templates for each new connection attempt. */
    credentials?: CredentialResolver;
    /** Called after a successful reconnect, with a fresh tools/list snapshot. */
    onReconnected?: (tools: Tool[]) => void;
    /** OAuth owner for a Streamable HTTP server, when configured. */
    oauth?: McpOAuth;
    /** Browser opener used for OAuth authorization; overridable in tests/hosts. */
    openAuthorizationUrl?: (url: string) => Promise<void>;
}
/** Per-top-level-request elicitation state. */
export interface ElicitationContext {
    /** URL strings the user approved in this top-level request (2026 retries reuse consent). */
    acceptedUrls: Set<string>;
    /** Resolves after the legacy 2025 completion notification for this URL elicitation. */
    waitForElicitationComplete(elicitationId: string): Promise<void>;
    /** Cancel the in-flight request(s) that initiated this elicitation. */
    cancelRequest(): void;
    /** Aborts when one of the requests that opened this elicitation settles. */
    requestSettled: AbortSignal | undefined;
}
/** Build the SDK transport for one resolved server config. */
export declare function createTransport(config: ServerConfig, authProvider?: AuthProvider): Transport;
/**
 * Owns one MCP `Client` and its lifecycle. `connect()` records failures in
 * `status` instead of letting one bad server break the plugin.
 */
export declare class McpConnection {
    readonly name: string;
    readonly config: ServerConfig;
    /** Provider registered with `ctx.mcpResources` while this connection is live. */
    readonly resources: McpResourceProvider;
    private client;
    private transport;
    private currentStatus;
    private closing;
    /**
     * In-flight requests. Legacy (2025-era) servers can send `elicitation/create`
     * without a protocol-level link to the originating request, so the active
     * context is the only attribution available there. Their deadlines are
     * paused while a user answers an elicitation.
     */
    private readonly activeRequests;
    /** Cleared when no top-level request remains active. */
    private readonly acceptedUrlElicitations;
    private readonly completedElicitationIds;
    private readonly elicitationCompletionWaiters;
    private readonly elicit?;
    private tasks;
    private readonly taskStore?;
    private readonly onWarning?;
    private readonly taskNotificationVersions;
    private readonly taskNotificationWaiters;
    private readonly lifecycleAbort;
    private readonly redactor;
    private readonly credentials?;
    private readonly clientOptions;
    private closingClient;
    private readonly onReconnected?;
    private readonly oauth?;
    private oauthServerUrl?;
    private readonly openAuthorizationUrl?;
    private reconnectTimer;
    private reconnectAttempts;
    private reconnectAttemptPromise;
    private reconnectNowPromise;
    private authorizationInProgress;
    private disposed;
    private readonly connectionWaiters;
    private readonly activeTaskFollowers;
    private readonly resumingTasks;
    constructor(name: string, config: ServerConfig, options?: McpConnectionOptions);
    /**
     * Create one SDK client generation. Every generation gets its own transport,
     * Tasks extension, notification handlers and task-aware dispatch; stale
     * generations become inert because their `onclose` checks the current client.
     */
    private createClient;
    /** Latest connection state, read by `/mcp-connector status`. */
    get status(): ServerState;
    /** Update the tool count shown by `/mcp-connector status` after a list change. */
    setToolCount(count: number): void;
    /** Protocol revision negotiated by the SDK, when connected. */
    get protocolVersion(): string | undefined;
    /** Exposed so the plugin's credentials/record-updated listener can match this server. */
    get oauthCredentialKey(): string | undefined;
    /** A credential reference changed: rebuild an established/failed/reconnecting connection now. */
    credentialsChanged(): void;
    /**
     * OAuth grant record changed. A connected transport reads the latest token
     * from ctx.credentials on every request, so no disruptive reconnect is needed;
     * when no connection is live, a newly supplied/updated record reconnects now.
     */
    oauthRecordChanged(): void;
    private canReconnectNow;
    /** Immediately retry the connection, resetting the automatic retry budget. */
    reconnectNow(): Promise<void>;
    private reconnectNowInternal;
    private runReconnectAttempt;
    /** Format an error with every resolved or issued secret removed. */
    private safeText;
    /** Establish a fresh SDK generation and load its initial tools list. */
    private establish;
    /** Wake task-follow loops and callers waiting for a successful connection. */
    private notifyConnection;
    /** Connection-owned callbacks for the OAuth owner's browser flow. */
    private oauthCallbacks;
    /** Retry the connection immediately after the browser flow stores a token. */
    private connectAfterAuthorization;
    /**
     * Explicitly start browser authorization for this server (the `/mcp-connector auth`
     * command). Resolves after the URL is opened and the callback is pending;
     * the background callback/token exchange then reconnects automatically.
     */
    authorize(): Promise<'authorized' | 'pending'>;
    /**
     * Forget saved OAuth credentials (tokens, client registration and discovery
     * state), drop the live authenticated session, and return to the passive
     * `authorizing` state. The next explicit authorization opens a fresh
     * browser flow instead of reusing the cleared grant.
     */
    clearOAuthCredentials(): Promise<void>;
    /**
     * Connect and list the server's tools. A successful connection installs the
     * automatic reconnect supervisor. An initial failure also enters that same
     * bounded backoff and returns an empty snapshot; the plugin's reconnected
     * callback fills in tools when a retry succeeds.
     */
    connect(): Promise<Tool[]>;
    /** Close the current SDK client without disabling the supervisor. */
    private closeCurrentClient;
    /** Handle an established generation's transport closing or reporting an error. */
    private handleConnectionLoss;
    /** Schedule one backoff attempt, or give up after the configured budget. */
    private queueReconnect;
    /** Create a fresh client/transport generation for one reconnect attempt. */
    private attemptReconnect;
    /** Whether an error likely came from the connection rather than protocol validation. */
    private looksLikeConnectionFailure;
    /** Wait until a reconnect succeeds, pausing the caller's tool deadline meanwhile. */
    private recoverAfterDisconnect;
    /** Start (or keep) resuming durable tasks for this server after a connection. */
    private resumePendingTasks;
    /**
     * Shared cancellation, timeout, connection-state and error-context wrapper
     * for every MCP request made over this connection.
     */
    private runRequest;
    /** Wait for the 2025 completion notification, including one already received. */
    private waitForElicitationComplete;
    /**
     * Prepare for an elicitation request: pause every in-flight deadline while
     * the user answers, and resolve the single calling agent (legacy requests
     * have no protocol-level request correlation). Refuse to guess when
     * concurrent requests belong to different agents.
     */
    private beginElicitation;
    /** The agent of the single in-flight caller, when attribution is unambiguous. */
    private currentAgent;
    /** Standard-schema validator that accepts either a normal result or a 2026 task handle. */
    private createTaskAwareResultSchema;
    /**
     * Install 2026 CreateTaskResult handling for every request method this
     * plugin issues besides tools/call (which uses TasksClientExtension). Typed
     * SDK methods still call `this.request`; overriding that one seam preserves
     * their pagination and response-cache behavior.
     */
    private installTaskAwareRequestDispatch;
    /** Send one request with a task-aware schema, following any task it returns. */
    private requestTaskAware;
    /**
     * Forward one `tools/call`, combining the caller's cancellation with a
     * per-call timeout. Errors always name the server and upstream tool.
     */
    callTool(rawName: string, args: Record<string, unknown>, signal: AbortSignal, agent?: Agent, taskSupport?: 'required' | 'optional' | 'forbidden'): Promise<unknown>;
    /** Whether this legacy tool is required to run as a task by both server and tool metadata. */
    private useLegacyTaskSupport;
    /** Send a 2025-11-25 task-augmented tools/call when the tool requires task support. */
    private callLegacyTask;
    /** Poll tasks/get for a 2025 task; tasks/result delivers input requests and the final result. */
    private followLegacyTask;
    /** Best-effort 2025 tasks/cancel after an interrupted task wait. */
    private cancelLegacyTask;
    /**
     * 2025-11-25 tasks/list (paginated). Returns undefined when the negotiated
     * protocol or the server does not declare tasks.list; an empty array is a
     * valid empty page set.
     */
    listLegacyTasks(signal: AbortSignal): Promise<LegacyTask[] | undefined>;
    /** Best-effort tasks/cancel after an interrupted wait. */
    private cancelTask;
    /**
     * Answer a task's outstanding inputRequests. Uses the same DSH question
     * callback as the MRTR elisitation path and the same top-level request
     * context (accepted URLs, completion notifications, paused deadlines).
     */
    private answerTaskInputs;
    /** Persist the latest observed state for a task, retaining its original creation time. */
    private persistTaskState;
    /** Bump the task's notification version and wake any poll loop sleeping on it. */
    private noteTaskNotification;
    /** Sleep for at most `ms`, but wake early when a task notification arrives. */
    private waitForTaskChange;
    /**
     * Opt this task into 2026 `notifications/tasks` by opening a taskIds-scoped
     * subscriptions/listen stream. Failure is non-fatal: polling remains the
     * fallback (and notifications are only a wakeup signal, never trusted as
     * the final snapshot).
     */
    private startTaskSubscription;
    /**
     * Reattach to a persisted task after restart. Unlike a live tool call this
     * path has no tool-call deadline and never sends tasks/cancel on shutdown;
     * it keeps waiting for the server task to settle. The normal follow loops
     * do the actual poll/result/input work and update the durable record.
     */
    resumeTaskRecord(record: TaskRecord, signal: AbortSignal): Promise<void>;
    /**
     * Poll a task until it is terminal. input_required prompts go through the
     * same userQuestions callback; failed/cancelled task states fail the tool
     * call. Caller abort and tool deadlines attempt tasks/cancel.
     */
    private followTask;
    /**
     * Run one resource operation with the same timeout and cancellation
     * semantics as a tool call. The SDK owns cursor paging; an explicit cursor
     * is passed through unchanged.
     */
    private requestResource;
    /** List every resource advertised by the server (the SDK aggregates pages). */
    listResources(signal: AbortSignal, agent?: Agent): Promise<ListResourcesResult['resources']>;
    /** List every resource template advertised by the server (the SDK aggregates pages). */
    listResourceTemplates(signal: AbortSignal, agent?: Agent): Promise<ListResourceTemplatesResult['resourceTemplates']>;
    /** List every prompt advertised by the server (the SDK aggregates pages). */
    listPrompts(signal: AbortSignal, agent?: Agent): Promise<ListPromptsResult['prompts']>;
    /** Fetch one prompt, forwarding string arguments unchanged. */
    getPrompt(rawName: string, args: Record<string, string> | undefined, signal: AbortSignal, agent?: Agent): Promise<GetPromptResult>;
    /** Close the SDK client (and, for stdio, its child process). Idempotent. */
    dispose(): Promise<void>;
}
