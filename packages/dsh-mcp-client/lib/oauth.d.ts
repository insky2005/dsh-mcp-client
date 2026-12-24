/**
 * DSH WebServer callback binding for MCP OAuth. The protocol and durable state
 * live in @insky2005/mcp-client-core; this module only adapts the DSH surface.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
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
export { McpOAuth, oauthCallbackPath, oauthCredentialKey, type McpOAuthOptions, type OAuthAcquireResult, type OAuthCallbacks, type OAuthCredentialStore, type OAuthPendingResult, type OAuthTokenResult, } from '@insky2005/mcp-client-core';
