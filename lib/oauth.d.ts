import type { IncomingMessage, ServerResponse } from 'node:http';
import { type AuthProvider } from '@modelcontextprotocol/client';
import { z } from 'zod';
import type { McpOAuthConfig } from './config.js';
import type { UrlConsentWebServer } from './url-consent.js';
/** Legacy callback path kept for compatibility with existing tests/records. */
export declare const OAUTH_CALLBACK_PATH = "/dsh-mcp-client/oauth/callback";
/** DCR-trusted MCP OAuth callback prefix; the suffix is the SHA-256 of the credential key. */
export declare const OAUTH_CALLBACK_PREFIX = "/mcp/oauth/callback/";
/** The pre-routing DSH WebServer request middleware used for cross-site OAuth callbacks. */
export type OAuthRequestMiddleware = (req: IncomingMessage, res: ServerResponse, next: () => Promise<void>) => Promise<void> | void;
/** Anonymous DSH WebServer route that delivers one authorization code to the waiting flow. */
export declare class OAuthCallbackBroker {
    private readonly webServer;
    private readonly pending;
    private readonly unregister;
    private disposed;
    constructor(webServer: UrlConsentWebServer, registerMiddleware?: (handler: OAuthRequestMiddleware) => () => void);
    /** Legacy shared redirect URI; new flows use {@link redirectUriFor}. */
    get redirectUri(): string;
    /** Full callback URI for a DCR-trusted callback path. */
    redirectUriFor(path: string): string;
    /** Register one state value and return its callback promise plus a disposer. */
    wait(state: string, path?: string): {
        code: Promise<{
            code: string;
            iss: string | undefined;
        }>;
        dispose(): void;
    };
    /** Remove a pending state and reject it with a readable failure. */
    cancel(state: string, error: Error): void;
    dispose(): void;
    private handle;
}
declare const OAuthRecordSchema: z.ZodObject<{
    version: z.ZodLiteral<1>;
    type: z.ZodLiteral<"mcp-oauth">;
    serverUrl: z.ZodString;
    redirectUri: z.ZodString;
    configuredClientId: z.ZodOptional<z.ZodString>;
    configuredScope: z.ZodOptional<z.ZodString>;
    issuer: z.ZodOptional<z.ZodString>;
    clientInformation: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
    discoveryState: z.ZodOptional<z.ZodUnknown>;
    resource: z.ZodOptional<z.ZodString>;
    tokens: z.ZodOptional<z.ZodObject<{
        access_token: z.ZodString;
        token_type: z.ZodOptional<z.ZodString>;
        refresh_token: z.ZodOptional<z.ZodString>;
        expires_in: z.ZodOptional<z.ZodNumber>;
        scope: z.ZodOptional<z.ZodString>;
    }, z.core.$loose>>;
    expiresAt: z.ZodOptional<z.ZodNumber>;
}, z.core.$loose>;
type OAuthRecord = z.infer<typeof OAuthRecordSchema>;
/** Credentials-provider record operations needed by OAuth. */
export interface OAuthCredentialStore {
    readRecord(key: string): Promise<{
        kind: string;
        payload: unknown;
    } | undefined>;
    modifyRecord(key: string, mutate: (current: {
        kind: string;
        payload: unknown;
    } | undefined) => Promise<{
        kind: string;
        payload: unknown;
    } | undefined>): Promise<{
        kind: string;
        payload: unknown;
    } | undefined>;
    deleteRecord?(key: string): Promise<void>;
}
export interface OAuthTokenResult {
    kind: 'token';
    token: string;
}
export interface OAuthPendingResult {
    kind: 'pending';
    authorizationUrl: string;
}
export type OAuthAcquireResult = OAuthTokenResult | OAuthPendingResult;
export interface OAuthCallbacks {
    /** The browser should be opened at this URL and `/mcp-connector status` should show it. */
    onAuthorizationUrl(url: string): void;
    /** The callback + token exchange completed and a fresh token is stored. */
    onAuthorized(): void;
    /** Authorization timed out, was denied, or failed before a token was stored. */
    onFailed(error: Error): void;
}
/** Require HTTPS, except loopback HTTP which is allowed for local development. */
export declare function assertOAuthUrl(value: string | URL): void;
/**
 * One server's OAuth owner. A credential key is derived from the server name
 * and configured endpoint (never from resolved secret values).
 */
export declare class McpOAuth {
    private readonly serverName;
    private readonly rawUrl;
    private readonly broker;
    readonly key: string;
    private readonly config;
    private readonly credentials;
    private readonly redirectUri;
    private readonly callbackPath;
    private readonly lifecycle;
    private pending;
    private refreshChain;
    private closed;
    private secretSink?;
    constructor(serverName: string, rawUrl: string, config: McpOAuthConfig, credentials: OAuthCredentialStore, broker: OAuthCallbackBroker);
    /** Whether an interactive browser flow currently owns this server's grant. */
    get hasPendingAuthorization(): boolean;
    /** Route every token read or written by this owner into the connection redactor. */
    setSecretSink(sink: (value: string | undefined) => void): this;
    private rememberRecordSecrets;
    private prefix;
    private usable;
    /** Read and validate the OAuth record for the current resolved endpoint. */
    read(serverUrl: string): Promise<OAuthRecord | undefined>;
    private update;
    private saveTokens;
    private clearTokens;
    /**
     * Forget every persisted part of this server's OAuth state: access and
     * refresh tokens, dynamic client registration and discovery metadata. No
     * network request is made; the next explicit authorization starts from a
     * clean record, which also avoids retrying a stale client registration.
     */
    clearCredentials(): Promise<void>;
    private fetchFor;
    private refresh;
    /** Use a stored token or refresh it; undefined means interactive authorization is required. */
    tryAccessToken(serverUrl: string, signal: AbortSignal): Promise<string | undefined>;
    /** Current bearer token, refreshing an expired grant before a request. */
    getAccessToken(serverUrl: string, signal: AbortSignal): Promise<string>;
    /** Refresh after a resource server rejects the current token with 401. */
    onUnauthorized(serverUrl: string, signal: AbortSignal): Promise<void>;
    /** Passive AuthProvider installed on the Streamable HTTP transport. */
    transportAuth(serverUrl: string, signal: AbortSignal): AuthProvider;
    private provider;
    /**
     * Return a usable token, or start the browser flow and resolve to `pending`.
     * `onAuthorized` is called from the background callback+exchange completion.
     */
    acquireToken(serverUrl: string, signal: AbortSignal, callbacks: OAuthCallbacks, force?: boolean): Promise<OAuthAcquireResult>;
    /** Stop pending browser work; the owning connection's lifecycle does the same through its signal. */
    dispose(): void;
}
export {};
