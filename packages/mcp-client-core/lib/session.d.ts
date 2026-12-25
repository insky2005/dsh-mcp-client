/**
 * One MCP server session: SDK client generation, transport, reconnect,
 * request deadlines/cancellation, discovery, elicitation correlation, Tasks and
 * OAuth. It is host-neutral and communicates only through explicit options.
 */
import { type AuthProvider, type ClientOptions, type ElicitRequest, type ElicitResult, type GetPromptResult, type ListPromptsResult, type ListResourcesResult, type ListResourceTemplatesResult, type Tool, type Transport } from '@modelcontextprotocol/client';
import { type McpServerConfig } from './config.js';
import { type LegacyTask } from './legacy-tasks.js';
import { type TaskRecord, type TaskRecordStore } from './task-record.js';
import type { ConnectionState } from './connection-state.js';
import { McpOAuth } from './oauth.js';
export type McpResourceRequest = {
    method: 'resources/list' | 'resources/templates/list';
    cursor?: string;
} | {
    method: 'resources/read';
    uri: string;
};
export interface McpResourceExecutionContext {
    signal: AbortSignal;
    context?: RequestContext;
}
export interface McpResourceProvider {
    request(request: McpResourceRequest, exec: McpResourceExecutionContext): Promise<unknown>;
}
/** Raised when a passive connection needs an explicit browser authorization. */
export declare class OAuthAuthorizationRequiredError extends Error {
    constructor();
}
export interface RequestContext {
    /** Stable identifier used only to disambiguate concurrent host requests. */
    readonly id: string;
}
export interface McpSessionEvents {
    /** Fired after a successful reconnect or fresh OAuth connection, with the fresh tools snapshot. */
    onReconnected?: (tools: Tool[]) => void;
}
export interface McpSessionClientInfo {
    name: string;
    version: string;
}
/** Optional host integrations supplied to one core session. */
export interface McpSessionOptions {
    /** Answer one MCP elicitation form. Omitting it means no elicitation capability is declared. */
    elicit?: (request: ElicitRequest, signal: AbortSignal, context: RequestContext | undefined, elicitation: ElicitationContext) => Promise<ElicitResult>;
    /** SDK list-changed handlers supplied by a host that owns its registration surface. */
    listChanged?: ClientOptions['listChanged'];
    /** Durable task records; when omitted, task progress is only kept in memory. */
    taskStore?: TaskRecordStore;
    /** Non-fatal diagnostics (for example a failed task-record write). */
    onWarning?: (message: string) => void;
    /** Resolve a fresh, fully-expanded server config before every connection attempt. */
    resolveConfig?: (signal: AbortSignal, secrets: {
        remember(value: string | undefined): void;
    }) => Promise<McpServerConfig | {
        config: McpServerConfig;
        secrets?: readonly string[];
    }>;
    /** Identity reported to MCP servers during the handshake. */
    clientInfo?: McpSessionClientInfo;
    /** Called after a successful reconnect. */
    onReconnected?: (tools: Tool[]) => void;
    /** Structured event hooks for embedders. */
    events?: McpSessionEvents;
    /** OAuth owner for a Streamable HTTP server, when configured. */
    oauth?: McpOAuth;
    /** Browser opener used for OAuth authorization; overridable in tests/hosts. */
    openAuthorizationUrl?: (url: string) => Promise<void>;
    /** Optional host wording for the passive OAuth-required status. */
    authorizationRequiredHint?: (serverName: string) => string;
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
export declare function createTransport(config: McpServerConfig, authProvider?: AuthProvider): Transport;
/**
 * Owns one MCP `Client` and its lifecycle. `connect()` records failures in
 * `status` instead of letting one bad server break the plugin.
 */
export declare class McpSession {
    readonly name: string;
    readonly config: McpServerConfig;
    /** Host-neutral resource operations for this session. */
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
    private readonly clientOptions;
    private readonly clientInfo;
    private readonly resolveConfig;
    private readonly events;
    private closingClient;
    private readonly onReconnected?;
    private readonly oauth?;
    private oauthServerUrl?;
    private readonly openAuthorizationUrl?;
    private readonly authorizationRequiredHint?;
    private reconnectTimer;
    private reconnectAttempts;
    private reconnectAttemptPromise;
    private reconnectNowPromise;
    private authorizationInProgress;
    private disposed;
    private readonly connectionWaiters;
    private readonly activeTaskFollowers;
    private readonly resumingTasks;
    constructor(name: string, config: McpServerConfig, options?: McpSessionOptions);
    /**
     * Create one SDK client generation. Every generation gets its own transport,
     * Tasks extension, notification handlers and task-aware dispatch; stale
     * generations become inert because their `onclose` checks the current client.
     */
    private createClient;
    /** Latest connection state of this session. */
    get status(): ConnectionState;
    /** Update the tool count after a list change. */
    setToolCount(count: number): void;
    /** Protocol revision negotiated by the SDK, when connected. */
    get protocolVersion(): string | undefined;
    /** Exposed so the plugin's credentials/record-updated listener can match this server. */
    get oauthCredentialKey(): string | undefined;
    /** A credential reference changed: rebuild an established/failed/reconnecting connection now. */
    credentialsChanged(): void;
    /**
     * OAuth grant record changed. A connected transport reads the latest token
     * from the host's credential store on every request, so no disruptive reconnect is needed;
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
     * Explicitly start browser authorization for this server (the explicit auth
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
    /**
     * Handle a 2026-07-28 403 insufficient_scope challenge (SEP-2350). Add the
     * challenged scopes to the requested scope union, run the interactive
     * authorization (browser), wait for the reconnected client, and let the
     * caller retry the original operation once on that fresh connection.
     */
    private stepUpInsufficientScope;
    /** Wait until a step-up authorization yields a connected fresh generation. */
    private waitForStepUpConnection;
    /**
     * Handle a 2025-11-25 URLElicitationRequiredError (-32042). The server
     * returns URL-mode elicitations in the error data; after the user consents,
     * wait for `notifications/elicitation/complete`, then retry the request once.
     */
    private answerUrlElicitationRequired;
    /** Wait for 2025-11-25 completion notifications, bounded by the elicitation budget. */
    private waitForUrlElicitationCompletions;
    /** Wait for the 2025 completion notification, including one already received. */
    private waitForElicitationComplete;
    /**
     * Prepare for an elicitation request: pause every in-flight deadline while
     * the user answers, and resolve the single calling request context (legacy requests
     * have no protocol-level request correlation). Refuse to guess when
     * concurrent requests belong to different request contexts.
     */
    private beginElicitation;
    /** The request context of the single in-flight caller, when attribution is unambiguous. */
    private currentRequestContext;
    /**
     * Forward one `tools/call`, combining the caller's cancellation with a
     * per-call timeout. Errors always name the server and upstream tool.
     */
    callTool(rawName: string, args: Record<string, unknown>, signal: AbortSignal, requestContext?: RequestContext, taskSupport?: 'required' | 'optional' | 'forbidden'): Promise<unknown>;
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
     * Answer a task's outstanding inputRequests through the same elicitation
     * callback as the MRTR elicitation path and the same top-level request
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
    listResources(signal: AbortSignal, requestContext?: RequestContext): Promise<ListResourcesResult['resources']>;
    /** List every resource template advertised by the server (the SDK aggregates pages). */
    listResourceTemplates(signal: AbortSignal, requestContext?: RequestContext): Promise<ListResourceTemplatesResult['resourceTemplates']>;
    /** List every prompt advertised by the server (the SDK aggregates pages). */
    listPrompts(signal: AbortSignal, requestContext?: RequestContext): Promise<ListPromptsResult['prompts']>;
    /** Fetch one prompt, forwarding string arguments unchanged. */
    getPrompt(rawName: string, args: Record<string, string> | undefined, signal: AbortSignal, requestContext?: RequestContext): Promise<GetPromptResult>;
    /** Close the SDK client (and, for stdio, its child process). Idempotent. */
    dispose(): Promise<void>;
}
