/**
 * One-time URL consent links served by the DSH web server. Clicking a link is
 * the explicit consent answer for a URL elicitation: the route atomically
 * consumes the token, records the click and redirects to the server-provided
 * https URL. The direct URL is never accepted from the link, so a crafted
 * query string cannot turn this into an open redirect.
 */
import { randomUUID } from 'node:crypto';
export class UrlConsentBroker {
    webServer;
    static PATH = '/dsh-mcp-client/url-consent';
    pending = new Map();
    unregister;
    disposed = false;
    constructor(webServer) {
        this.webServer = webServer;
        this.unregister = webServer.register({
            kind: 'prefix',
            path: UrlConsentBroker.PATH,
            auth: 'anonymous',
            handler: (req, res) => this.handle(req, res),
        });
    }
    /** Mint one consent link for a validated target URL. */
    link(target) {
        if (this.disposed)
            throw new Error('the URL consent route is disposed');
        const token = randomUUID();
        let resolve;
        const clicked = new Promise((done) => { resolve = done; });
        this.pending.set(token, { target, resolve });
        const url = new URL(`${UrlConsentBroker.PATH}/${encodeURIComponent(token)}`, this.webServer.getOrigin()).href;
        let disposed = false;
        return {
            url,
            clicked,
            dispose: () => {
                if (disposed)
                    return;
                disposed = true;
                this.pending.delete(token);
            },
        };
    }
    dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        this.unregister();
        this.pending.clear();
    }
    handle(req, res) {
        let pathname;
        try {
            pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
        }
        catch {
            pathname = '';
        }
        const prefix = `${UrlConsentBroker.PATH}/`;
        const token = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : '';
        const pending = token === '' ? undefined : this.pending.get(token);
        if (pending === undefined) {
            res.writeHead(404, {
                'Content-Type': 'text/plain; charset=utf-8',
                'Cache-Control': 'no-store',
            });
            res.end('This URL consent link is invalid or has already been used.');
            return;
        }
        // Consume before redirecting so reloading the link cannot replay consent.
        this.pending.delete(token);
        res.writeHead(302, {
            Location: pending.target,
            'Cache-Control': 'no-store',
        });
        res.end();
        pending.resolve();
    }
}
