import type { IncomingMessage, ServerResponse } from 'node:http';
/** The subset of DSH's webServer service this broker needs. */
export interface UrlConsentWebServer {
    getOrigin(): string;
    register(route: UrlConsentRoute): () => void;
}
export interface UrlConsentRoute {
    kind: 'prefix';
    path: string;
    auth: 'anonymous';
    handler(req: IncomingMessage, res: ServerResponse): void;
}
export interface UrlConsentLink {
    url: string;
    clicked: Promise<void>;
    /** Revoke the link; after this it returns 404. Safe to call repeatedly. */
    dispose(): void;
}
export declare class UrlConsentBroker {
    private readonly webServer;
    static readonly PATH = "/dsh-mcp-client/url-consent";
    private readonly pending;
    private readonly unregister;
    private disposed;
    constructor(webServer: UrlConsentWebServer);
    /** Mint one consent link for a validated target URL. */
    link(target: string): UrlConsentLink;
    dispose(): void;
    private handle;
}
