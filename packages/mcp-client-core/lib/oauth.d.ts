import { type AuthProvider } from '@modelcontextprotocol/client';
import { z } from 'zod';
import type { McpOAuthConfig } from './config.js';
/** OAuth callback operations a host provides. */
export interface OAuthCallbackBroker {
    /** Full redirect URI for a registered callback path. */
    redirectUriFor(path: string): string;
    /** Register one state and return its callback promise plus a disposer. */
    wait(state: string, path?: string): {
        code: Promise<{
            code: string;
            iss: string | undefined;
        }>;
        dispose(): void;
    };
}
export interface McpOAuthOptions {
    /** Prefix for the credential store namespace (host owns the actual store). */
    credentialNamespace?: string;
    /** Public client name sent during dynamic client registration. */
    clientName?: string;
    /** Override callback path; by default it is derived from the credential key. */
    callbackPath?: string;
}
export declare const OAUTH_CALLBACK_PREFIX = "/mcp/oauth/callback/";
/** Stable key derived from server identity and configured endpoint; never from a secret. */
export declare function oauthCredentialKey(serverName: string, rawUrl: string, namespace?: string): string;
export declare function oauthCallbackPath(credentialKey: string): string;
declare const OAuthRecordSchema: z.ZodObject<{
    version: z.ZodLiteral<1>;
    type: z.ZodLiteral<"mcp-oauth">;
    serverUrl: z.ZodString;
    redirectUri: z.ZodString;
    configuredClientId: z.ZodOptional<z.ZodString>;
    configuredScope: z.ZodOptional<z.ZodString>;
    configuredClientRegistration: z.ZodOptional<z.ZodString>;
    configuredClientMetadataUrl: z.ZodOptional<z.ZodString>;
    stepUpScope: z.ZodOptional<z.ZodString>;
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
    /** The browser should be opened at this URL and the host should expose it in status. */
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
    /** Scope union widened by a 403 insufficient_scope challenge, if any. */
    private stepUpScope;
    private readonly clientName;
    constructor(serverName: string, rawUrl: string, config: McpOAuthConfig, credentials: OAuthCredentialStore, broker: OAuthCallbackBroker, options?: McpOAuthOptions);
    /** Whether an interactive browser flow currently owns this server's grant. */
    get hasPendingAuthorization(): boolean;
    /** Route every token read or written by this owner into the connection redactor. */
    setSecretSink(sink: (value: string | undefined) => void): this;
    private rememberRecordSecrets;
    private prefix;
    private registrationMode;
    /** The CIMD URL handed to the SDK, or undefined when this mode must not use it. */
    private cimdUrl;
    private usable;
    /** Read and validate the OAuth record for the current resolved endpoint. */
    read(serverUrl: string): Promise<OAuthRecord | undefined>;
    /** The scope to request next: the configured scope, widened after a challenge. */
    private requestedScope;
    /**
     * Remember the scope set from a 403 insufficient_scope WWW-Authenticate
     * challenge (SEP-2350). RFC 6749 section 6 does not let a refresh widen scope,
     * so the caller must run an interactive authorization with this union.
     */
    addChallengeScope(serverUrl: string, requiredScope: string): Promise<string | undefined>;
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
