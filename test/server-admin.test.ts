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

function harness(
  initial: Record<string, unknown> = { old: { transport: 'stdio', command: 'node' } },
  actionLog?: { reconnect: string[]; authorize: string[]; clearOAuth?: string[]; listResources?: string[]; listPrompts?: string[] },
) {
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
    getRuntime: () => ({
      old: { status: { state: 'connected', tools: 2 }, tools: [
        {
          name: 'mcp__old__echo', rawName: 'echo', description: 'Echo text.',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
          timeoutMs: 60000, taskSupport: null, enabled: true,
        },
        {
          name: 'mcp__old__second', rawName: 'second', description: '',
          inputSchema: { type: 'object' }, timeoutMs: 60000, taskSupport: 'optional', enabled: false,
        },
      ] },
    }),
    reconnect: async (serverName) => { actionLog?.reconnect.push(serverName) },
    authorize: async (serverName) => { actionLog?.authorize.push(serverName); return 'pending' },
    clearOAuth: async (serverName) => { actionLog?.clearOAuth?.push(serverName) },
    listResources: async (serverName) => {
      actionLog?.listResources?.push(serverName)
      return {
        resources: [{ uri: 'note://welcome', name: 'welcome', description: 'A small note.' }],
        resourceTemplates: [{ uriTemplate: 'greet://{name}', name: 'greeting' }],
      }
    },
    listPrompts: async (serverName) => {
      actionLog?.listPrompts?.push(serverName)
      return { prompts: [{ name: 'greeting', description: 'Greet a person by name.', arguments: [{ name: 'name', required: true }] }] }
    },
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
      expect((got.json() as { runtime: unknown }).runtime).toMatchObject({
        old: { status: { state: 'connected', tools: 2 }, tools: [
          {
            name: 'mcp__old__echo', rawName: 'echo', description: 'Echo text.',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
            timeoutMs: 60000, taskSupport: null, enabled: true,
          },
          {
            name: 'mcp__old__second', rawName: 'second', description: '',
            inputSchema: { type: 'object' }, timeoutMs: 60000, taskSupport: 'optional', enabled: false,
          },
        ] },
      })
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

  it('exports the server map as standard mcp.json JSON or YAML', async () => {
    const h = harness({
      old: { transport: 'stdio', command: 'node', args: ['srv.js'], disabledTools: ['danger'], enabled: false },
      remote: { transport: 'streamable-http', url: 'https://example.test/mcp', headers: { 'X-Test': '1' } },
    })
    try {
      const initial = await call(h.route, 'GET')
      const revision = (initial.json() as { revision: string }).revision
      const exported = await call(h.route, 'POST', { revision, exportConfig: { format: 'json' } }, adminHeaders())
      expect(exported.status()).toBe(200)
      const json = exported.json() as { filename: string; format: string; text: string }
      expect(json.filename).toBe('mcp.json')
      expect(json.format).toBe('json')
      const document = JSON.parse(json.text) as { mcpServers: Record<string, Record<string, unknown>> }
      expect(document.mcpServers.old).toMatchObject({ type: 'stdio', command: 'node', args: ['srv.js'] })
      expect(document.mcpServers.old!['x-dsh']).toMatchObject({ enabled: false, disabledTools: ['danger'] })
      expect(document.mcpServers.remote).toMatchObject({ type: 'http', url: 'https://example.test/mcp' })

      const yaml = await call(h.route, 'POST', { revision, exportConfig: { format: 'yaml' } }, adminHeaders())
      expect(yaml.status()).toBe(200)
      const yamlBody = yaml.json() as { filename: string; text: string }
      expect(yamlBody.filename).toBe('mcp.yaml')
      expect(yamlBody.text).toContain('mcpServers:')
      expect(yamlBody.text).toContain('type: stdio')
      expect(h.edits).toHaveLength(0)

      const bad = await call(h.route, 'POST', { revision, exportConfig: { format: 'xml' } }, adminHeaders())
      expect(bad.status()).toBe(400)
    } finally {
      h.dispose()
    }
  })

  it('imports JSON mcp.json with merge support, warnings, and config validation', async () => {
    const h = harness({ old: { transport: 'stdio', command: 'node' } })
    try {
      const initial = await call(h.route, 'GET')
      const revision = (initial.json() as { revision: string }).revision
      const invalid = await call(h.route, 'POST', { revision, importConfig: { text: '{ not-json' } }, adminHeaders())
      expect(invalid.status()).toBe(400)
      expect(h.edits).toHaveLength(0)

      const text = JSON.stringify({ mcpServers: {
        demo: { type: 'http', url: 'https://example.test/mcp' },
        added: { type: 'stdio', command: 'node', extra: 'ignored' },
      } })
      const imported = await call(h.route, 'POST', {
        revision, importConfig: { text, format: 'json', mode: 'merge' },
      }, adminHeaders())
      expect(imported.status()).toBe(200)
      expect(imported.json()).toMatchObject({ ok: true, mode: 'merge', format: 'json', imported: 2 })
      expect((imported.json() as { warnings: string[] }).warnings).toEqual(['server "added": ignored unknown field "extra"'])
      expect(h.edits).toHaveLength(1)
      const servers = (h.edits[0]!.result as { servers: Record<string, Record<string, unknown>> }).servers
      expect(servers.old).toMatchObject({ transport: 'stdio', command: 'node', enabled: true })
      expect(servers.demo).toMatchObject({ transport: 'streamable-http', url: 'https://example.test/mcp' })
      expect(servers.added).toMatchObject({ transport: 'stdio', command: 'node' })

      const repeat = await call(h.route, 'POST', { revision, importConfig: { text, mode: 'merge' } }, adminHeaders())
      expect(repeat.status()).toBe(409)
    } finally {
      h.dispose()
    }
  })

  it('imports YAML with replace mode and rejects invalid server fields', async () => {
    const h = harness({ old: { transport: 'stdio', command: 'node' } })
    try {
      const initial = await call(h.route, 'GET')
      const revision = (initial.json() as { revision: string }).revision
      const bad = await call(h.route, 'POST', {
        revision, importConfig: { text: 'mcpServers:\n  new:\n    type: stdio\n', format: 'yaml' },
      }, adminHeaders())
      expect(bad.status()).toBe(400)
      expect(h.edits).toHaveLength(0)

      const yaml = [
        'mcpServers:',
        '  new:',
        '    type: http',
        '    url: https://example.test/mcp',
        '    disabledTools: [echo]',
        '',
      ].join('\n')
      const imported = await call(h.route, 'POST', {
        revision, importConfig: { text: yaml, format: 'yaml', mode: 'replace' },
      }, adminHeaders())
      expect(imported.status()).toBe(200)
      expect(imported.json()).toMatchObject({ ok: true, mode: 'replace', format: 'yaml', imported: 1 })
      const servers = (h.edits[0]!.result as { servers: Record<string, unknown> }).servers
      expect(servers).not.toHaveProperty('old')
      expect(servers).toMatchObject({ new: { transport: 'streamable-http', url: 'https://example.test/mcp', disabledTools: ['echo'] } })
    } finally {
      h.dispose()
    }
  })

  it('accepts DSH Desktop forwarded requests that carry no Origin, but still refuses cross-site ones', async () => {
    const h = harness()
    try {
      const initial = await call(h.route, 'GET')
      const revision = (initial.json() as { revision: string }).revision
      const body = { revision, action: 'reconnect', serverName: 'old' }

      // DSH Desktop serves the page at dsh-app://app, then its authenticated
      // forwarder strips Origin before the Host route receives the request.
      const forwardedHeaders = adminHeaders()
      delete (forwardedHeaders as Partial<typeof forwardedHeaders>).origin
      const forwarded = await call(h.route, 'POST', body, forwardedHeaders)
      expect(forwarded.status()).toBe(200)

      // Keeping the desktop page origin is also same-origin.
      const desktopOrigin = await call(h.route, 'POST', body, adminHeaders({ origin: 'dsh-app://app' }))
      expect(desktopOrigin.status()).toBe(200)

      // A browser-attached cross-site marker is still refused even without Origin.
      const crossSite = await call(h.route, 'POST', body, { ...forwardedHeaders, 'sec-fetch-site': 'cross-site' })
      expect(crossSite.status()).toBe(403)
      const nullOrigin = await call(h.route, 'POST', body, adminHeaders({ origin: 'null' }))
      expect(nullOrigin.status()).toBe(403)
      const siblingScheme = await call(h.route, 'POST', body, adminHeaders({ origin: 'dsh-app://other' }))
      expect(siblingScheme.status()).toBe(403)
    } finally {
      h.dispose()
    }
  })

  it('runs reconnect, authorize and logout for configured servers only, with revision and duplicate checks', async () => {
    const log = {
      reconnect: [] as string[], authorize: [] as string[], clearOAuth: [] as string[],
      listResources: [] as string[], listPrompts: [] as string[],
    }
    const h = harness(undefined, log)
    try {
      const initial = await call(h.route, 'GET')
      const revision = (initial.json() as { revision: string }).revision
      const reconnect = await call(h.route, 'POST', { revision, action: 'reconnect', serverName: 'old' }, adminHeaders())
      expect(reconnect.status()).toBe(200)
      expect(reconnect.json()).toMatchObject({ ok: true, action: 'reconnect', serverName: 'old' })
      expect(h.edits).toHaveLength(0)
      expect(log.reconnect).toEqual(['old'])

      const authorize = await call(h.route, 'POST', { revision, action: 'authorize', serverName: 'old' }, adminHeaders())
      expect(authorize.status()).toBe(200)
      expect(authorize.json()).toMatchObject({ ok: true, action: 'authorize', serverName: 'old', outcome: 'pending' })
      expect(log.authorize).toEqual(['old'])

      const logout = await call(h.route, 'POST', { revision, action: 'logout', serverName: 'old' }, adminHeaders())
      expect(logout.status()).toBe(200)
      expect(logout.json()).toMatchObject({ ok: true, action: 'logout', serverName: 'old', outcome: 'cleared' })
      expect(log.clearOAuth).toEqual(['old'])

      const listed = await call(h.route, 'POST', { revision, action: 'listResources', serverName: 'old' }, adminHeaders())
      expect(listed.status()).toBe(200)
      expect(listed.json()).toMatchObject({
        ok: true,
        action: 'listResources',
        serverName: 'old',
        resources: [{ uri: 'note://welcome', name: 'welcome' }],
        resourceTemplates: [{ uriTemplate: 'greet://{name}', name: 'greeting' }],
      })
      expect(log.listResources).toEqual(['old'])

      const prompts = await call(h.route, 'POST', { revision, action: 'listPrompts', serverName: 'old' }, adminHeaders())
      expect(prompts.status()).toBe(200)
      expect(prompts.json()).toMatchObject({
        ok: true,
        action: 'listPrompts',
        serverName: 'old',
        prompts: [{ name: 'greeting', description: 'Greet a person by name.', arguments: [{ name: 'name', required: true }] }],
      })
      expect(log.listPrompts).toEqual(['old'])

      const unknown = await call(h.route, 'POST', { revision, action: 'reconnect', serverName: 'missing' }, adminHeaders())
      expect(unknown.status()).toBe(404)
      const invalid = await call(h.route, 'POST', { revision, action: 'restart', serverName: 'old' }, adminHeaders())
      expect(invalid.status()).toBe(400)
      const mixed = await call(h.route, 'POST', { revision, action: 'reconnect', serverName: 'old', servers: {} }, adminHeaders())
      expect(mixed.status()).toBe(400)
      const stale = await call(h.route, 'POST', { revision: 'old', action: 'reconnect', serverName: 'old' }, adminHeaders())
      expect(stale.status()).toBe(409)
      const format = await call(h.route, 'POST', { revision, action: 'reconnect', serverName: 'old' },
        adminHeaders({ 'content-type': 'text/plain' }))
      expect(format.status()).toBe(415)
      const crossOrigin = await call(h.route, 'POST', { revision, action: 'reconnect', serverName: 'old' },
        adminHeaders({ origin: 'http://evil.example' }))
      expect(crossOrigin.status()).toBe(403)
      expect(h.edits).toHaveLength(0)
    } finally {
      h.dispose()
    }
  })

  it('serializes actions per server and returns action failures as JSON errors', async () => {
    let release: (() => void) | undefined
    let view: AdminConfigView = {
      entry: { options: { id: 'insky2005-dsh-mcp-client', name: '@insky2005/dsh-mcp-client', config: { servers: { old: {} } } } },
      inherited: {},
      override: {},
    }
    let registered: ServerAdminRoute | undefined
    const api = new ServerAdminApi({
      webServer: { register(route) { registered = route; return () => {} } },
      configEditor: {
        configuration: () => [view],
        async editRow() {},
      },
      packageName: '@insky2005/dsh-mcp-client',
      getServers: () => ({ old: {} }),
      getRuntime: () => ({ old: { status: { state: 'connected', tools: 0 }, tools: [] } }),
      reconnect: () => new Promise<void>((resolve) => { release = resolve }),
      authorize: async () => { throw new Error('OAuth is not configured for this server.') },
      clearOAuth: async () => { throw new Error('OAuth is not configured for this server.') },
      listResources: async () => ({ resources: [], resourceTemplates: [] }),
      listPrompts: async () => ({ prompts: [] }),
    })
    try {
      const initial = await call(registered!, 'GET')
      const revision = (initial.json() as { revision: string }).revision
      const first = call(registered!, 'POST', { revision, action: 'reconnect', serverName: 'old' }, adminHeaders())
      await new Promise(resolve => setTimeout(resolve, 0))
      const duplicate = await call(registered!, 'POST', { revision, action: 'reconnect', serverName: 'old' }, adminHeaders())
      expect(duplicate.status()).toBe(409)
      release!()
      expect((await first).status()).toBe(200)

      const failed = await call(registered!, 'POST', { revision, action: 'authorize', serverName: 'old' }, adminHeaders())
      expect(failed.status()).toBe(400)
      expect(failed.json()).toEqual({ ok: false, error: 'OAuth is not configured for this server.' })
    } finally {
      api.dispose()
    }
  })

  it('rejects reconnect, authorize and logout actions while a server is disabled', async () => {
    const log = {
      reconnect: [] as string[], authorize: [] as string[], clearOAuth: [] as string[],
      listResources: [] as string[], listPrompts: [] as string[],
    }
    const h = harness({ old: { transport: 'stdio', command: 'node', enabled: false } }, log)
    try {
      const initial = await call(h.route, 'GET')
      const revision = (initial.json() as { revision: string }).revision
      for (const action of ['reconnect', 'authorize', 'logout', 'listResources', 'listPrompts'] as const) {
        const response = await call(h.route, 'POST', { revision, action, serverName: 'old' }, adminHeaders())
        expect(response.status()).toBe(400)
        expect((response.json() as { error: string }).error).toContain('disabled')
      }
      expect(log.reconnect).toEqual([])
      expect(log.authorize).toEqual([])
      expect(log.clearOAuth).toEqual([])
      expect(log.listResources).toEqual([])
      expect(log.listPrompts).toEqual([])
      expect(h.edits).toHaveLength(0)
    } finally {
      h.dispose()
    }
  })
})
