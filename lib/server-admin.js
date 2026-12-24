/**
 * Authenticated browser API for the plugin's server-management page.
 *
 * The Plugin Manager's config form only exposes schema fields marked
 * `volatile`. MCP servers are ordinary config (editing them restarts the
 * plugin), so this route uses `configEditor.editRow()` instead. The normal
 * Loader reconciliation then applies the new config and rebuilds connections.
 */
import { randomUUID } from 'node:crypto';
/** Shared with client.js; same-origin authenticated route. */
export const SERVER_ADMIN_PATH = '/dsh-mcp-client/admin/servers';
const ADMIN_HEADER = 'x-dsh-mcp-client-admin';
const MAX_BODY_BYTES = 1024 * 1024;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function headerValue(value) {
    return Array.isArray(value) ? value[0] : value;
}
function sendJson(res, status, body) {
    if (res.headersSent)
        return;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(body));
}
async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > MAX_BODY_BYTES)
            throw new Error(`request body exceeds ${MAX_BODY_BYTES} bytes`);
        chunks.push(buffer);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function sameOrigin(req) {
    const origin = headerValue(req.headers.origin);
    const host = headerValue(req.headers.host);
    if (origin === undefined || host === undefined)
        return false;
    try {
        return new URL(origin).host === host;
    }
    catch {
        return false;
    }
}
export class ServerAdminApi {
    options;
    revision = `rev-${randomUUID()}`;
    unregister;
    mutating = false;
    disposed = false;
    constructor(options) {
        this.options = options;
        this.unregister = options.webServer.register({
            kind: 'exact',
            path: SERVER_ADMIN_PATH,
            auth: 'required',
            handler: (req, res) => this.handle(req, res),
        });
    }
    dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        this.unregister();
    }
    findConfigView() {
        return this.options.configEditor.configuration().find(view => view.entry.options?.name === this.options.packageName);
    }
    async handle(req, res) {
        try {
            if (req.method === 'GET') {
                sendJson(res, 200, { revision: this.revision, servers: this.options.getServers() });
                return;
            }
            if (req.method !== 'POST') {
                res.writeHead(405, { Allow: 'GET, POST' });
                res.end();
                return;
            }
            if (!sameOrigin(req)) {
                sendJson(res, 403, { ok: false, error: 'Cross-origin requests are not allowed.' });
                return;
            }
            if (headerValue(req.headers[ADMIN_HEADER]) !== '1'
                || (headerValue(req.headers['content-type']) ?? '').split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
                sendJson(res, 415, { ok: false, error: 'Expected the MCP Connector JSON request format.' });
                return;
            }
            if (this.disposed || this.mutating) {
                sendJson(res, 409, { ok: false, error: 'A configuration change is already in progress.' });
                return;
            }
            let body;
            try {
                body = await readJson(req);
            }
            catch (error) {
                sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
                return;
            }
            if (!isRecord(body) || typeof body.revision !== 'string' || !isRecord(body.servers)) {
                sendJson(res, 400, { ok: false, error: 'Expected { revision, servers }.' });
                return;
            }
            if (body.revision !== this.revision) {
                sendJson(res, 409, { ok: false, error: 'The configuration has changed; reload the server list.', revision: this.revision });
                return;
            }
            const view = this.findConfigView();
            if (view === undefined) {
                sendJson(res, 503, { ok: false, error: 'The MCP Connector configuration entry is not available.' });
                return;
            }
            this.mutating = true;
            try {
                await this.options.configEditor.editRow(view.entry, (current) => ({
                    ...current,
                    servers: body.servers,
                }));
            }
            catch (error) {
                this.mutating = false;
                const message = error instanceof Error ? error.message : String(error);
                this.options.onWarning?.(`mcp-client: server management save failed: ${message}`);
                sendJson(res, 400, { ok: false, error: message });
                return;
            }
            // A successful edit reconciles the Loader, which disposes this plugin
            // generation and starts a new one. Keep this generation read-only until
            // it goes away; the new handler has a fresh revision.
            sendJson(res, 200, { ok: true });
        }
        catch (error) {
            this.options.onWarning?.(`mcp-client: server management request failed: ${error instanceof Error ? error.message : String(error)}`);
            sendJson(res, 500, { ok: false, error: 'The server management request failed.' });
        }
    }
}
export function createServerAdminApi(options) {
    return new ServerAdminApi(options);
}
