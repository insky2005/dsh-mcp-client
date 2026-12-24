/**
 * Authenticated browser API for the plugin's server-management page.
 *
 * The Plugin Manager's config form only exposes schema fields marked
 * `volatile`. MCP servers are ordinary config (editing them restarts the
 * plugin), so this route uses `configEditor.editRow()` instead. The normal
 * Loader reconciliation then applies the new config and rebuilds connections.
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ServerState } from './status.js'
import { exportConfigTransfer, parseConfigTransfer, validateConfigServers } from './config-transfer.js'

/** Shared with client.js; same-origin authenticated route. */
export const SERVER_ADMIN_PATH = '/dsh-mcp-client/admin/servers'
const ADMIN_HEADER = 'x-dsh-mcp-client-admin'
const MAX_BODY_BYTES = 1024 * 1024

export interface AdminConfigEntry {
  options?: {
    id?: unknown
    name?: unknown
    config?: unknown
  }
}

export interface AdminConfigView {
  entry: AdminConfigEntry
  inherited: Record<string, unknown>
  override: Record<string, unknown>
}

/** One registered tool as shown by the management page. */
export interface ServerAdminTool {
  /** Public DSH tool name (`mcp__<server>__<tool>`). */
  name: string
  /** Raw MCP tool name used to persist per-tool disabled state. */
  rawName: string
  description: string
  /** JSON Schema the model fills when calling the tool. */
  inputSchema: Record<string, unknown>
  /** Effective per-call timeout, inherited from this server's `toolCallTimeoutMs`. */
  timeoutMs: number
  /** MCP tool execution metadata; null means the server did not declare task support. */
  taskSupport: 'required' | 'optional' | 'forbidden' | null
  /** Whether this tool is currently registered with DSH. */
  enabled: boolean
}

/** Live connection state and the tools this plugin currently exposes for a server. */
export interface ServerAdminRuntime {
  status: ServerState
  tools: readonly ServerAdminTool[]
}

/** Resource listing returned by the management page's on-demand listResources action. */
export interface ServerAdminResourceList {
  /** MCP `resources/list` entries: uri, name, optional title, description, mimeType, size. */
  resources: readonly unknown[]
  /** MCP `resources/templates/list` entries: uriTemplate, name, optional title, description, mimeType. */
  resourceTemplates: readonly unknown[]
}

/** Prompt listing returned by the management page's on-demand listPrompts action. */
export interface ServerAdminPromptList {
  /** MCP `prompts/list` entries: name, optional title, description and argument declarations. */
  prompts: readonly unknown[]
}

/** Minimal face of `ctx.get('configEditor')` needed here. */
export interface ServerAdminConfigEditor {
  configuration(): readonly AdminConfigView[]
  editRow(
    entry: AdminConfigEntry,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
}

export interface ServerAdminRoute {
  kind: 'exact' | 'prefix'
  path: string
  auth?: 'required' | 'anonymous' | ((request: unknown) => 'required' | 'anonymous' | 'deny')
  handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void | Promise<void>
}

/** Minimal face of `ctx.get('webServer')` needed here. */
export interface ServerAdminWebServer {
  register(route: ServerAdminRoute): () => void
}

export interface ServerAdminOptions {
  webServer: ServerAdminWebServer
  configEditor: ServerAdminConfigEditor
  packageName: string
  /** Current resolved servers, from this plugin's active config. */
  getServers(): Record<string, unknown>
  /** Live state of the current plugin generation, keyed by serverName. */
  getRuntime(): Record<string, ServerAdminRuntime>
  /** Immediately retry one live connection without starting browser authorization. */
  reconnect(serverName: string): Promise<void>
  /** Explicit OAuth authorization (may return as soon as the browser flow is pending). */
  authorize(serverName: string): Promise<'authorized' | 'pending'>
  /** Clear the saved OAuth grant and return the server to its passive authorizing state. */
  clearOAuth(serverName: string): Promise<void>
  /** List the resources and resource templates advertised by one live server. */
  listResources(serverName: string): Promise<ServerAdminResourceList>
  /** List the prompt templates advertised by one live server. */
  listPrompts(serverName: string): Promise<ServerAdminPromptList>
  /** Optional warning logger for failed writes. */
  onWarning?(message: string): void
}

interface AdminRequest {
  revision: string
  servers: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new Error(`request body exceeds ${MAX_BODY_BYTES} bytes`)
    chunks.push(buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

function sameOrigin(req: IncomingMessage): boolean {
  // DSH Desktop loads the page from its `dsh-app://app` scheme and its
  // authenticated request forwarder strips Origin before the Host route sees
  // it. The route itself already requires an authenticated Peer, so absence of
  // Origin is not an anonymous request. A browser-originated cross-site POST
  // still carries an Origin (or Sec-Fetch-Site: cross-site) and is refused.
  if (headerValue(req.headers['sec-fetch-site']) === 'cross-site') return false
  const origin = headerValue(req.headers.origin)
  const host = headerValue(req.headers.host)
  if (origin === undefined) return true
  if (host === undefined) return false
  try {
    const parsed = new URL(origin)
    if (parsed.protocol === 'dsh-app:' && parsed.host === 'app') return true
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host === host
  } catch {
    return false
  }
}

export class ServerAdminApi {
  private readonly revision = `rev-${randomUUID()}`
  private readonly unregister: () => void
  private readonly activeActions = new Set<string>()
  private mutating = false
  private disposed = false

  constructor(private readonly options: ServerAdminOptions) {
    this.unregister = options.webServer.register({
      kind: 'exact',
      path: SERVER_ADMIN_PATH,
      auth: 'required',
      handler: (req, res) => this.handle(req, res),
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unregister()
  }

  private findConfigView(): AdminConfigView | undefined {
    return this.options.configEditor.configuration().find(view =>
      view.entry.options?.name === this.options.packageName)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (req.method === 'GET') {
        sendJson(res, 200, {
          revision: this.revision,
          servers: this.options.getServers(),
          runtime: this.options.getRuntime(),
        })
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'GET, POST' })
        res.end()
        return
      }
      if (!sameOrigin(req)) {
        sendJson(res, 403, { ok: false, error: 'Cross-origin requests are not allowed.' })
        return
      }
      if (headerValue(req.headers[ADMIN_HEADER]) !== '1'
        || (headerValue(req.headers['content-type']) ?? '').split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
        sendJson(res, 415, { ok: false, error: 'Expected the MCP Connector JSON request format.' })
        return
      }
      if (this.disposed || this.mutating) {
        sendJson(res, 409, { ok: false, error: 'A configuration change is already in progress.' })
        return
      }

      let body: unknown
      try {
        body = await readJson(req)
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
        return
      }
      if (!isRecord(body) || typeof body.revision !== 'string') {
        sendJson(res, 400, { ok: false, error: 'Expected a server configuration request with a revision.' })
        return
      }
      if (body.revision !== this.revision) {
        sendJson(res, 409, { ok: false, error: 'The configuration has changed; reload the server list.', revision: this.revision })
        return
      }
      if (body.action !== undefined) {
        await this.handleAction(res, body)
        return
      }
      if (body.exportConfig !== undefined) {
        this.handleExport(res, body.exportConfig)
        return
      }
      if (body.importConfig !== undefined) {
        await this.handleImport(res, body.importConfig)
        return
      }
      if (!isRecord(body.servers)) {
        sendJson(res, 400, { ok: false, error: 'Expected { revision, servers }.' })
        return
      }

      const view = this.findConfigView()
      if (view === undefined) {
        sendJson(res, 503, { ok: false, error: 'The MCP Connector configuration entry is not available.' })
        return
      }

      this.mutating = true
      try {
        await this.options.configEditor.editRow(view.entry, (current) => ({
          ...current,
          servers: body.servers as Record<string, unknown>,
        }))
      } catch (error) {
        this.mutating = false
        const message = error instanceof Error ? error.message : String(error)
        this.options.onWarning?.(`mcp-client: server management save failed: ${message}`)
        sendJson(res, 400, { ok: false, error: message })
        return
      }

      // A successful edit reconciles the Loader, which disposes this plugin
      // generation and starts a new one. Keep this generation read-only until
      // it goes away; the new handler has a fresh revision.
      sendJson(res, 200, { ok: true })
    } catch (error) {
      this.options.onWarning?.(`mcp-client: server management request failed: ${error instanceof Error ? error.message : String(error)}`)
      sendJson(res, 500, { ok: false, error: 'The server management request failed.' })
    }
  }

  /** Serialize the active server list in a portable, standard `.mcp.json` shape. */
  private handleExport(res: ServerResponse, spec: unknown): void {
    if (!isRecord(spec) || (spec.format !== 'json' && spec.format !== 'yaml')) {
      sendJson(res, 400, { ok: false, error: 'Expected { revision, exportConfig: { format: "json" | "yaml" } }.' })
      return
    }
    const exported = exportConfigTransfer(this.options.getServers(), spec.format)
    sendJson(res, 200, {
      ok: true,
      format: spec.format,
      filename: exported.filename,
      text: exported.text,
    })
  }

  /** Parse a JSON/YAML config document and replace or merge the active server list. */
  private async handleImport(res: ServerResponse, spec: unknown): Promise<void> {
    if (!isRecord(spec)
      || typeof spec.text !== 'string'
      || (spec.format !== undefined && spec.format !== 'auto' && spec.format !== 'json' && spec.format !== 'yaml')
      || (spec.mode !== undefined && spec.mode !== 'replace' && spec.mode !== 'merge')) {
      sendJson(res, 400, {
        ok: false,
        error: 'Expected { revision, importConfig: { text, format?: "auto" | "json" | "yaml", mode?: "replace" | "merge" } }.',
      })
      return
    }
    const mode = spec.mode ?? 'replace'
    let parsed
    try {
      parsed = parseConfigTransfer(spec.text, spec.format ?? 'auto')
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
      return
    }
    let servers: Record<string, unknown>
    try {
      servers = mode === 'merge'
        ? validateConfigServers({ ...this.options.getServers(), ...parsed.servers })
        : parsed.servers
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
      return
    }

    const view = this.findConfigView()
    if (view === undefined) {
      sendJson(res, 503, { ok: false, error: 'The MCP Connector configuration entry is not available.' })
      return
    }

    this.mutating = true
    try {
      await this.options.configEditor.editRow(view.entry, (current) => ({ ...current, servers }))
    } catch (error) {
      this.mutating = false
      const message = error instanceof Error ? error.message : String(error)
      this.options.onWarning?.(`mcp-client: config import failed: ${message}`)
      sendJson(res, 400, { ok: false, error: message })
      return
    }
    sendJson(res, 200, {
      ok: true,
      mode,
      format: parsed.format,
      imported: Object.keys(parsed.servers).length,
      warnings: parsed.warnings,
    })
  }

  private async handleAction(res: ServerResponse, body: Record<string, unknown>): Promise<void> {
    const action = body.action
    const serverName = body.serverName
    if ((action !== 'reconnect' && action !== 'authorize' && action !== 'logout'
      && action !== 'listResources' && action !== 'listPrompts')
      || typeof serverName !== 'string' || serverName === ''
      || body.servers !== undefined) {
      sendJson(res, 400, {
        ok: false,
        error: 'Expected { revision, action: "reconnect" | "authorize" | "logout" | "listResources" | "listPrompts", serverName }.',
      })
      return
    }
    if (!Object.hasOwn(this.options.getServers(), serverName)) {
      sendJson(res, 404, { ok: false, error: `MCP server ${JSON.stringify(serverName)} is not configured.` })
      return
    }
    const serverConfig = this.options.getServers()[serverName]
    if (isRecord(serverConfig) && serverConfig.enabled === false) {
      sendJson(res, 400, { ok: false, error: `MCP server ${JSON.stringify(serverName)} is disabled. Enable it before running ${action}.` })
      return
    }
    if (this.activeActions.has(serverName)) {
      sendJson(res, 409, { ok: false, error: `An action is already in progress for server ${JSON.stringify(serverName)}.` })
      return
    }

    this.activeActions.add(serverName)
    try {
      if (action === 'reconnect') {
        await this.options.reconnect(serverName)
        sendJson(res, 200, { ok: true, action, serverName, outcome: 'reconnected' })
      } else if (action === 'authorize') {
        const outcome = await this.options.authorize(serverName)
        sendJson(res, 200, { ok: true, action, serverName, outcome })
      } else if (action === 'logout') {
        await this.options.clearOAuth(serverName)
        sendJson(res, 200, { ok: true, action, serverName, outcome: 'cleared' })
      } else if (action === 'listResources') {
        const listed = await this.options.listResources(serverName)
        sendJson(res, 200, {
          ok: true,
          action,
          serverName,
          resources: listed.resources,
          resourceTemplates: listed.resourceTemplates,
        })
      } else {
        const listed = await this.options.listPrompts(serverName)
        sendJson(res, 200, { ok: true, action, serverName, prompts: listed.prompts })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.options.onWarning?.(`mcp-client: ${action} for "${serverName}" failed: ${message}`)
      sendJson(res, 400, { ok: false, error: message })
    } finally {
      this.activeActions.delete(serverName)
    }
  }
}

export function createServerAdminApi(options: ServerAdminOptions): ServerAdminApi {
  return new ServerAdminApi(options)
}
