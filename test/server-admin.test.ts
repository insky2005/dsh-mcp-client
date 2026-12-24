/** Auth, revision and configEditor wiring for the server-management HTTP API. */
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import {
  SERVER_ADMIN_PATH,
  ServerAdminApi,
  type AdminConfigEntry,
  type AdminConfigView,
  type ServerAdminConfigEditor,
  type ServerAdminRoute,
  type ServerAdminWebServer,
} from '../src/server-admin.js'

interface MockResponse {
  res: ServerResponse
  status(): number
  json(): unknown
  text(): string
}

function request(method: string, body?: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  return Object.assign(req, {
    method,
    headers: {
      host: '127.0.0.1:61077',
      ...headers,
    },
  }) as unknown as IncomingMessage
}

function response(): MockResponse {
  let body = ''
  const headers: Record<string, string> = {}
  let resultStatus = 200
  const res = {
    headersSent: false,
    set statusCode(value: number) { resultStatus = value },
    get statusCode() { return resultStatus },
    setHeader(name: string, value: string) { headers[name.toLowerCase()] = value },
    writeHead(value: number, extra?: Record<string, string>) {
      resultStatus = value
      if (extra !== undefined) for (const [name, v] of Object.entries(extra)) headers[name.toLowerCase()] = v
    },
    end(chunk?: string) {
      if (chunk !== undefined) body += chunk
      ;(this as unknown as { headersSent: boolean }).headersSent = true
    },
  } as unknown as ServerResponse
  return {
    res,
    status: () => resultStatus,
    text: () => body,
    json: () => JSON.parse(body) as unknown,
  }
}

function harness(initial: Record<string, unknown> = { old: { transport: 'stdio', command: 'node' } }) {
  let view: AdminConfigView = {
    entry: { options: { id: 'insky2005-dsh-mcp-client', name: '@insky2005/dsh-mcp-client', config: { servers: initial } } },
    inherited: {},
    override: { servers: initial },
  }
  const edits: Array<{ entry: AdminConfigEntry; result: Record<string, unknown> }> = []
  const editor: ServerAdminConfigEditor = {
    configuration: () => [view],
    async editRow(entry, change) {
      const result = change({ servers: initial }, {})
      edits.push({ entry, result })
      view = { ...view, override: result }
    },
  }
  let registered: { route: ServerAdminRoute; unregister: () => void } | undefined
  let unregistered = false
  const webServer: ServerAdminWebServer = {
    register(route) {
      registered = { route, unregister: () => { unregistered = true } }
      return registered.unregister
    },
  }
  const api = new ServerAdminApi({
    webServer,
    configEditor: editor,
    packageName: '@insky2005/dsh-mcp-client',
    getServers: () => (view.entry.options?.config as { servers: Record<string, unknown> } | undefined)?.servers ?? initial,
  })
  if (registered === undefined) throw new Error('admin route was not registered')
  return { api, route: registered.route, edits, dispose: () => api.dispose(), wasUnregistered: () => unregistered }
}

async function call(route: ServerAdminRoute, method: string, body?: unknown, headers?: Record<string, string>) {
  const out = response()
  await route.handler(request(method, body, headers), out.res)
  return out
}

function adminHeaders(extra: Record<string, string> = {}) {
  return {
    origin: 'http://127.0.0.1:61077',
    'content-type': 'application/json',
    'x-dsh-mcp-client-admin': '1',
    ...extra,
  }
}

describe('server-management admin API', () => {
  it('registers an authenticated exact route and returns a revision with the servers', async () => {
    const h = harness()
    try {
      expect(h.route.kind).toBe('exact')
      expect(h.route.path).toBe(SERVER_ADMIN_PATH)
      expect(h.route.auth).toBe('required')
      const got = await call(h.route, 'GET')
      expect(got.status()).toBe(200)
      expect(got.json()).toMatchObject({ servers: { old: { command: 'node' } } })
      expect(typeof (got.json() as { revision: string }).revision).toBe('string')
      h.dispose()
      expect(h.wasUnregistered()).toBe(true)
    } finally {
      h.dispose()
    }
  })

  it('saves the whole servers map through configEditor and retires the submitting generation', async () => {
    const h = harness()
    try {
      const initial = await call(h.route, 'GET')
      const revision = (initial.json() as { revision: string }).revision
      const next = { newServer: { transport: 'stdio', command: 'python' } }
      const saved = await call(h.route, 'POST', { revision, servers: next }, adminHeaders())
      expect(saved.status()).toBe(200)
      expect(saved.json()).toEqual({ ok: true })
      expect(h.edits).toHaveLength(1)
      expect((h.edits[0]!.result as { servers: unknown }).servers).toEqual(next)
      expect(h.edits[0]!.entry.options?.id).toBe('insky2005-dsh-mcp-client')
      // The first edit disposes this generation; a duplicate in-flight save
      // must not touch the next generation.
      const again = await call(h.route, 'POST', { revision, servers: {} }, adminHeaders())
      expect(again.status()).toBe(409)
      expect(h.edits).toHaveLength(1)
    } finally {
      h.dispose()
    }
  })

  it('rejects cross-origin, wrong-format and stale-revision requests', async () => {
    const h = harness()
    try {
      const cross = await call(h.route, 'POST', { revision: 'x', servers: {} },
        adminHeaders({ origin: 'http://evil.example' }))
      expect(cross.status()).toBe(403)
      const format = await call(h.route, 'POST', { revision: 'x', servers: {} }, adminHeaders({ 'content-type': 'text/plain' }))
      expect(format.status()).toBe(415)
      const header = await call(h.route, 'POST', { revision: 'x', servers: {} }, adminHeaders({ 'x-dsh-mcp-client-admin': 'no' }))
      expect(header.status()).toBe(415)
      const stale = await call(h.route, 'POST', { revision: 'not-current', servers: {} }, adminHeaders())
      expect(stale.status()).toBe(409)
      expect(h.edits).toHaveLength(0)
    } finally {
      h.dispose()
    }
  })
})
