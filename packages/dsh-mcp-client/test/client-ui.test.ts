/**
 * Renders the Client slot factory with the real React runtime and exercises the
 * server-management form without a browser shell. The slot owner supplies
 * `view: page`; the Client half reads and writes the authenticated admin API.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import TestRenderer from 'react-test-renderer'
import type { ReactTestRenderer, ReactTestInstance } from 'react-test-renderer'
import { exportConfigTransfer, parseConfigTransfer } from '../src/config-transfer.js'

const CLIENT_PATH = fileURLToPath(new URL('../client.js', import.meta.url))

interface LoadedClient {
  factory(require: (name: string) => unknown): {
    apply(ctx: unknown): void
    inject: string[]
  }
}

function loadClientFactory(): LoadedClient['factory'] {
  let loaded: LoadedClient | undefined
  const key = '__ModuleLoader__'
  const globals = globalThis as typeof globalThis & { window?: unknown }
  const previous = globals.window
  globals.window = { [key]: { load(value: LoadedClient) { loaded = value } } }
  try {
    vm.runInThisContext(readFileSync(CLIENT_PATH, 'utf8'), { filename: CLIENT_PATH })
  } finally {
    if (previous === undefined) delete globals.window
    else globals.window = previous
  }
  if (loaded === undefined) throw new Error('client bundle did not call __ModuleLoader__.load')
  expect(loaded.id).toBe('@insky2005/dsh-mcp-client')
  return loaded.factory
}

interface Harness {
  component: (props: { view: 'summary' | 'page' }) => React.ReactElement
  mainPage: (props: Record<string, unknown>) => React.ReactElement
  icon: (props: { size: number; active: boolean }) => React.ReactElement
  sidebarEntry: { name: string; id: string; order: number; label: () => string }
  mainEntry: { name: string; key: string }
  renderer: ReactTestRenderer
  calls: Array<{ ops: Array<{ op: string; path: string[]; value: unknown }>; revision: string }>
  actions: Array<{ action: string; serverName: string; revision: string }>
  getServers(): Record<string, unknown>
  restoreFetch(): void
}

const factory = loadClientFactory()

async function createHarness(initialServers: Record<string, unknown> = {
  demo: { transport: 'stdio', command: 'node', args: ['server.js'] },
}, initialRuntime?: Record<string, unknown>): Promise<Harness> {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  let servers = structuredClone(initialServers)
  let revision = 'rev-1'
  let sequence = 1
  const calls: Harness['calls'] = []
  const actions: Harness['actions'] = []
  let runtime: Record<string, unknown> = initialRuntime ?? {
    demo: { status: { state: 'connected', tools: 2 }, tools: [
      { name: 'mcp__demo__echo', description: 'Echo text back.' },
      { name: 'mcp__demo__fail', description: 'Always fails.' },
    ] },
  }
  const previousFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input)).toBe('/dsh-mcp-client/admin/servers')
    const body = init?.method === 'POST'
      ? JSON.parse(String(init.body)) as {
          revision: string
          servers?: Record<string, unknown>
          action?: string
          serverName?: string
          exportConfig?: { format: string }
          importConfig?: { text: string; format?: string; mode?: string }
        }
      : undefined
    const response = init?.method === 'POST'
      ? (() => {
          if (body!.action !== undefined) {
            actions.push({ action: body!.action, serverName: body!.serverName!, revision: body!.revision })
            if (body!.revision !== revision) {
              return new Response(JSON.stringify({ ok: false, error: 'stale revision' }), { status: 409 })
            }
            const current = runtime[body!.serverName!] as {
              status: { state: string; tools?: number }
              tools: Array<{ name: string; description: string }>
            }
            if (body!.action === 'reconnect') {
              current.status = { state: 'connected', tools: current.tools.length }
              return new Response(JSON.stringify({ ok: true, action: 'reconnect', serverName: body!.serverName, outcome: 'reconnected' }), { status: 200 })
            }
            if (body!.action === 'authorize') {
              runtime[body!.serverName!] = {
                status: { state: 'authorizing' },
                tools: current.tools,
              }
              return new Response(JSON.stringify({ ok: true, action: 'authorize', serverName: body!.serverName, outcome: 'pending' }), { status: 200 })
            }
            if (body!.action === 'logout') {
              runtime[body!.serverName!] = {
                status: { state: 'authorizing', lastError: `run /mcp-connector auth ${body!.serverName}` },
                tools: current.tools,
              }
              return new Response(JSON.stringify({ ok: true, action: 'logout', serverName: body!.serverName, outcome: 'cleared' }), { status: 200 })
            }
            if (body!.action === 'listResources') {
              return new Response(JSON.stringify({
                ok: true,
                action: 'listResources',
                serverName: body!.serverName,
                resources: [
                  { uri: 'note://welcome', name: 'welcome', title: 'Welcome note', description: 'A small Markdown note.', mimeType: 'text/markdown' },
                  { uri: 'blob://tiny', name: 'tiny-blob', mimeType: 'application/octet-stream' },
                ],
                resourceTemplates: [
                  { uriTemplate: 'greet://{name}', name: 'greeting', description: 'Parameterized greeting resource.', mimeType: 'text/plain' },
                ],
              }), { status: 200 })
            }
            if (body!.action === 'listPrompts') {
              return new Response(JSON.stringify({
                ok: true,
                action: 'listPrompts',
                serverName: body!.serverName,
                prompts: [
                  {
                    name: 'greeting',
                    title: 'Greeting',
                    description: 'Greet a person by name.',
                    arguments: [{ name: 'name', description: 'Who to greet.', required: true }],
                  },
                ],
              }), { status: 200 })
            }
            return new Response(JSON.stringify({ ok: false, error: 'unsupported action' }), { status: 400 })
          }
          if (body!.exportConfig !== undefined) {
            if (body!.revision !== revision) {
              return new Response(JSON.stringify({ ok: false, error: 'stale revision' }), { status: 409 })
            }
            const format = body!.exportConfig.format === 'yaml' ? 'yaml' : 'json'
            const exported = exportConfigTransfer(servers, format)
            return new Response(JSON.stringify({
              ok: true, format, filename: exported.filename, text: exported.text,
            }), { status: 200 })
          }
          if (body!.importConfig !== undefined) {
            if (body!.revision !== revision) {
              return new Response(JSON.stringify({ ok: false, error: 'stale revision' }), { status: 409 })
            }
            let parsed
            try {
              parsed = parseConfigTransfer(body!.importConfig.text, body!.importConfig.format as never ?? 'auto')
            } catch (error) {
              return new Response(JSON.stringify({ ok: false, error: String((error as Error).message) }), { status: 400 })
            }
            const mode = body!.importConfig.mode === 'merge' ? 'merge' : 'replace'
            const nextServers = mode === 'merge' ? { ...servers, ...parsed.servers } : parsed.servers
            calls.push({ ops: [{ op: 'set', path: ['servers'], value: nextServers }], revision: body!.revision })
            servers = structuredClone(nextServers)
            runtime = Object.fromEntries(Object.keys(servers).map(name =>
              [name, runtime[name] ?? { status: { state: 'connecting' }, tools: [] }]))
            sequence += 1
            revision = `rev-${sequence}`
            return new Response(JSON.stringify({
              ok: true, mode, format: parsed.format, imported: Object.keys(parsed.servers).length, warnings: parsed.warnings,
            }), { status: 200 })
          }
          calls.push({ ops: [{ op: 'set', path: ['servers'], value: body!.servers }], revision: body!.revision })
          if (body!.revision !== revision) {
            return new Response(JSON.stringify({ ok: false, error: 'stale revision' }), { status: 409 })
          }
          servers = structuredClone(body!.servers!)
          runtime = Object.fromEntries(Object.keys(servers).map(name => {
            const config = servers[name] as { enabled?: boolean; disabledTools?: unknown }
            const previous = runtime[name] as { status?: { state?: string }; tools?: Array<Record<string, unknown>> } | undefined
            const previousStatus = previous?.status
            const status = config.enabled === false
              ? { state: 'disabled' }
              : previousStatus === undefined || previousStatus.state === 'disabled'
                ? { state: 'connecting' }
                : previousStatus
            const disabledTools = Array.isArray(config.disabledTools) ? config.disabledTools : []
            const tools = (previous?.tools ?? []).map(tool => ({
              ...tool,
              enabled: !disabledTools.includes(tool.rawName ?? tool.name),
            }))
            return [name, { status, tools }]
          }))
          sequence += 1
          revision = `rev-${sequence}`
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        })()
      : new Response(JSON.stringify({ revision, servers, runtime }), { status: 200 })
    return response
  }) as typeof fetch

  let component: Harness['component'] | undefined
  let mainPage: Harness['mainPage'] | undefined
  let icon: Harness['icon'] | undefined
  let sidebarEntry: Harness['sidebarEntry'] | undefined
  let mainEntry: Harness['mainEntry'] | undefined
  const plugin = factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected client require: ${name}`)
  })
  const otherSlots: string[] = []
  plugin.apply({
    effect(fn: () => unknown) { return fn() },
    locale: { register: () => () => {} },
    slots: {
      inject: (_name: string, fn: () => unknown) => fn(),
      register: (options: unknown, value: never) => {
        const opts = options as Record<string, unknown>
        if (opts.name === 'plugins.row.config') component = value
        else if (opts.name === 'main') {
          mainPage = value
          mainEntry = opts as unknown as NonNullable<Harness['mainEntry']>
        } else if (opts.name === 'sidebar.panellist') {
          icon = value
          sidebarEntry = opts as unknown as NonNullable<Harness['sidebarEntry']>
        } else otherSlots.push(String(opts.name))
        return () => {}
      },
    },
  })
  if (component === undefined) throw new Error('row config slot did not capture a component')
  if (mainPage === undefined || mainEntry === undefined) throw new Error('main slot did not capture a component')
  if (icon === undefined || sidebarEntry === undefined) throw new Error('sidebar.panellist did not capture an icon')
  expect(otherSlots).toEqual([])
  let renderer: ReactTestRenderer
  TestRenderer.act(() => {
    renderer = TestRenderer.create(React.createElement(component, { view: 'summary' }))
  })
  // Wait for the initial GET that populates the remote config store.
  await TestRenderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  return {
    component,
    mainPage,
    icon,
    sidebarEntry,
    mainEntry,
    renderer: renderer!,
    calls,
    actions,
    getServers: () => structuredClone(servers),
    restoreFetch: () => { globalThis.fetch = previousFetch },
  }
}

async function flush(): Promise<void> {
  await TestRenderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function text(renderer: ReactTestRenderer): string {
  return JSON.stringify(renderer.toJSON())
}

function buttons(renderer: ReactTestRenderer): ReactTestInstance[] {
  return renderer.root.findAllByType('button')
}

function control(renderer: ReactTestRenderer, id: string): ReactTestInstance {
  return renderer.root.find(node =>
    (node.type === 'input' || node.type === 'textarea' || node.type === 'select') && node.props.id === id)
}

async function clickNamed(renderer: ReactTestRenderer, label: string): Promise<void> {
  const button = buttons(renderer).find(candidate => JSON.stringify(candidate.children).includes(label))
  if (button === undefined) throw new Error(`button not found: ${label}`)
  await TestRenderer.act(async () => { button.props.onClick() })
}

function card(renderer: ReactTestRenderer, name: string): ReactTestInstance {
  const article = renderer.root.findAllByType('article').find(node =>
    node.findAllByType('code').some(code =>
      code.props.className === 'mcp-ui-name' && code.children.join('') === name))
  if (article === undefined) throw new Error(`server card not found: ${name}`)
  return article
}

async function clickInCard(renderer: ReactTestRenderer, name: string, label: string): Promise<void> {
  const button = card(renderer, name).findAllByType('button')
    .find(candidate => JSON.stringify(candidate.children).includes(label))
  if (button === undefined) throw new Error(`button not found in ${name}: ${label}`)
  await TestRenderer.act(async () => { button.props.onClick() })
}

function toolItem(renderer: ReactTestRenderer, name: string): ReactTestInstance {
  const item = renderer.root.findAll(node => node.props.className === 'mcp-ui-tool-item').find(node =>
    node.findAllByType('code').some(code => code.children.join('') === name))
  if (item === undefined) throw new Error(`tool item not found: ${name}`)
  return item
}

async function clickInTool(renderer: ReactTestRenderer, name: string, label: string): Promise<void> {
  const button = toolItem(renderer, name).findAllByType('button')
    .find(candidate => JSON.stringify(candidate.children).includes(label))
  if (button === undefined) throw new Error(`button not found in ${name}: ${label}`)
  await TestRenderer.act(async () => { button.props.onClick() })
}

describe('MCP server management client page', () => {
  it('renders the summary and server list, then adds, validates, saves, and deletes a server', async () => {
    const h = await createHarness()
    try {
      expect(text(h.renderer)).toContain('View MCP server status and tools, and manage servers.')
      await TestRenderer.act(async () => { h.renderer.update(React.createElement(h.component, { view: 'page' })) })
      expect(text(h.renderer)).toContain('demo')
      expect(text(h.renderer)).toContain('node server.js')
      expect(text(h.renderer)).toContain('Add server')

      await clickNamed(h.renderer, 'Add server')
      expect(text(h.renderer)).toContain('Add a server')

      await clickNamed(h.renderer, 'Save changes')
      expect(h.calls).toHaveLength(0)
      expect(text(h.renderer)).toContain('Enter a server name.')

      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-name').props.onChange({ target: { value: 'newServer' } })
        control(h.renderer, 'mcp-ui-command').props.onChange({ target: { value: 'python' } })
        control(h.renderer, 'mcp-ui-args').props.onChange({ target: { value: 'server.py\n--port\n3000' } })
        control(h.renderer, 'mcp-ui-env').props.onChange({ target: { value: 'TOKEN=${credential:TOKEN}\nMODE=test' } })
      })
      await clickNamed(h.renderer, 'Save changes')
      await flush()
      expect(h.calls).toHaveLength(1)
      expect(h.calls[0]!.revision).toBe('rev-1')
      const saved = h.getServers() as Record<string, {
        args: string[]
        env: Record<string, string>
        reconnect: { enabled: boolean }
        command: string
      }>
      expect(saved.newServer).toBeDefined()
      expect(saved.newServer!.args).toEqual(['server.py', '--port', '3000'])
      expect(saved.newServer!.env.TOKEN).toBe('${credential:TOKEN}')
      expect(saved.newServer!.reconnect.enabled).toBe(true)
      expect(saved.demo!.command).toBe('node')
      expect(text(h.renderer)).toContain('newServer')
      expect(text(h.renderer)).toContain('Saved. The plugin will reload its connections with the new configuration.')

      await clickNamed(h.renderer, 'Remove')
      expect(text(h.renderer)).toContain('Remove “demo”?')
      const confirm = h.renderer.root.find(node =>
        node.type === 'div' && node.props.className === 'mcp-ui-confirm')
      const confirmButton = confirm.findAllByType('button').find(button => JSON.stringify(button.children).includes('Remove'))
      await TestRenderer.act(async () => { confirmButton!.props.onClick() })
      await flush()
      expect(h.calls).toHaveLength(2)
      expect(h.getServers().demo).toBeUndefined()
    } finally {
      await TestRenderer.act(async () => { h.renderer.unmount() })
      h.restoreFetch()
    }
  }, 30_000)

  it('validates HTTP URLs and rejects OAuth combined with an Authorization header', async () => {
    const h = await createHarness({
      api: { transport: 'streamable-http', url: 'https://example.test/mcp', headers: {} },
    })
    try {
      await TestRenderer.act(async () => { h.renderer.update(React.createElement(h.component, { view: 'page' })) })
      await clickNamed(h.renderer, 'Edit')
      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-headers').props.onChange({ target: { value: 'Authorization: Bearer ${credential:API_TOKEN}' } })
        control(h.renderer, 'mcp-ui-oauth-enabled').props.onChange({ target: { checked: true } })
      })
      await clickNamed(h.renderer, 'Save changes')
      expect(h.calls).toHaveLength(0)
      expect(text(h.renderer)).toContain('Do not set an Authorization header when OAuth is enabled.')

      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-headers').props.onChange({ target: { value: 'X-Test: yes' } })
        control(h.renderer, 'mcp-ui-oauth-scope').props.onChange({ target: { value: 'mcp:read' } })
      })
      await clickNamed(h.renderer, 'Save changes')
      await flush()
      expect(h.calls).toHaveLength(1)
      const api = (h.getServers() as Record<string, { oauth?: { scope: string }; headers: Record<string, string> }>).api!
      expect(api.headers).toEqual({ 'X-Test': 'yes' })
      expect(api.oauth?.scope).toBe('mcp:read')

      // Invalid URL must be rejected locally without touching the form.
      await clickNamed(h.renderer, 'Edit')
      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-url').props.onChange({ target: { value: 'not a url' } })
      })
      await clickNamed(h.renderer, 'Save changes')
      await flush()
      expect(h.calls).toHaveLength(1)
      expect(text(h.renderer)).toContain('Enter a valid http(s) URL or a ${credential:NAME} template.')
    } finally {
      await TestRenderer.act(async () => { h.renderer.unmount() })
      h.restoreFetch()
    }
  }, 30_000)

  it('edits the OAuth client registration mode and CIMD metadata URL', async () => {
    const h = await createHarness({
      api: { transport: 'streamable-http', url: 'https://example.test/mcp', headers: {} },
    })
    try {
      await TestRenderer.act(async () => { h.renderer.update(React.createElement(h.component, { view: 'page' })) })
      await clickNamed(h.renderer, 'Edit')
      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-oauth-enabled').props.onChange({ target: { checked: true } })
      })
      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-oauth-registration').props.onChange({ target: { value: 'cimd' } })
      })
      await clickNamed(h.renderer, 'Save changes')
      expect(h.calls).toHaveLength(0)
      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-oauth-registration').props.onChange({ target: { value: 'cimd' } })
        control(h.renderer, 'mcp-ui-oauth-metadata').props.onChange({
          target: { value: 'https://client.example.test/oauth/client-metadata.json' },
        })
      })
      await clickNamed(h.renderer, 'Save changes')
      await flush()
      const api = (h.getServers() as Record<string, { oauth?: Record<string, unknown> }>).api!
      expect(api.oauth?.clientRegistration).toBe('cimd')
      expect(api.oauth?.clientMetadataUrl).toBe('https://client.example.test/oauth/client-metadata.json')
    } finally {
      await TestRenderer.act(async () => { h.renderer.unmount() })
      h.restoreFetch()
    }
  }, 30_000)

  it('shows live status, lists tools, and sends reconnect and authorize actions for the right server', async () => {
    const h = await createHarness({
      demo: { transport: 'stdio', command: 'node', args: ['server.js'] },
      secure: { transport: 'streamable-http', url: 'https://example.test/mcp', headers: {}, oauth: {} },
      broken: { transport: 'stdio', command: 'node', args: ['missing.js'] },
    }, {
      demo: {
        status: { state: 'connected', tools: 2 },
        tools: [
          { name: 'mcp__demo__echo', description: 'Echo text back.' },
          { name: 'mcp__demo__fail', description: 'Always fails.' },
        ],
      },
      secure: { status: { state: 'authorizing' }, tools: [] },
      broken: { status: { state: 'failed', error: 'spawn ENOENT' }, tools: [] },
    })
    try {
      await TestRenderer.act(async () => { h.renderer.update(React.createElement(h.component, { view: 'page' })) })
      expect(text(h.renderer)).toContain('Connected')
      expect(text(h.renderer)).toContain('2 tools')
      expect(text(h.renderer)).toContain('Waiting for authorization')
      expect(text(h.renderer)).toContain('Connection failed')
      expect(text(h.renderer)).toContain('spawn ENOENT')

      // No tool names until asked; then the currently registered tool list appears.
      expect(text(h.renderer)).not.toContain('mcp__demo__echo')
      await clickInCard(h.renderer, 'demo', 'View tools')
      expect(text(h.renderer)).toContain('mcp__demo__echo')
      expect(text(h.renderer)).toContain('Echo text back.')
      expect(text(h.renderer)).toContain('mcp__demo__fail')
      await clickInCard(h.renderer, 'demo', 'Hide tools')
      expect(text(h.renderer)).not.toContain('mcp__demo__echo')

      // Reconnect is offered for every server and only targets that server.
      const demoButtons = card(h.renderer, 'demo').findAllByType('button')
      expect(demoButtons.some(button => JSON.stringify(button.children).includes('Authorize'))).toBe(false)
      await clickInCard(h.renderer, 'demo', 'Reconnect')
      await flush()
      expect(h.actions).toEqual([{ action: 'reconnect', serverName: 'demo', revision: 'rev-1' }])
      expect(text(h.renderer)).toContain('Reconnected demo.')

      // Authorize is only shown for OAuth servers and reports the pending browser flow.
      const secureButtons = card(h.renderer, 'secure').findAllByType('button')
      expect(secureButtons.some(button => JSON.stringify(button.children).includes('Authorize'))).toBe(true)
      await clickInCard(h.renderer, 'secure', 'Authorize')
      await flush()
      expect(h.actions[1]).toEqual({ action: 'authorize', serverName: 'secure', revision: 'rev-1' })
      expect(text(h.renderer)).toContain('authorization page for secure')
    } finally {
      await TestRenderer.act(async () => { h.renderer.unmount() })
      h.restoreFetch()
    }
  }, 30_000)

  it('registers a sidebar panel entry and renders the standalone MCP Connector page', async () => {
    const h = await createHarness()
    try {
      expect(h.sidebarEntry).toMatchObject({ name: 'sidebar.panellist', id: 'mcp-connector', order: 30 })
      expect(h.sidebarEntry.label()).toBe('MCP Connector')
      expect(h.mainEntry).toMatchObject({ name: 'main', key: 'mcp-connector' })
      const glyph = h.icon({ size: 18, active: false })
      expect(glyph.type).toBe('svg')
      expect(glyph.props.width).toBe(18)
      expect(glyph.props.height).toBe(18)
      expect(glyph.props['aria-hidden']).toBe(true)

      await TestRenderer.act(async () => { h.renderer.unmount() })
      let renderer: ReactTestRenderer
      await TestRenderer.act(async () => {
        renderer = TestRenderer.create(React.createElement(h.mainPage, {}))
      })
      await flush()
      expect(text(renderer!)).toContain('MCP Connector')
      expect(text(renderer!)).toContain('Manage MCP servers, view connection status and tools, and reconnect or authorize servers.')
      expect(text(renderer!)).toContain('demo')
      expect(text(renderer!)).toContain('Connected')
      expect(text(renderer!)).toContain('Add server')
      // The standalone page owns its one <h1>; the embedded manager adds no
      // second page heading or nested scroll container.
      expect(renderer!.root.findAllByType('h1')).toHaveLength(1)
      expect(renderer!.root.findAllByType('h3')).toHaveLength(0)
      await TestRenderer.act(async () => { renderer!.unmount() })
    } finally {
      h.restoreFetch()
    }
  }, 30_000)

  it('confirms OAuth sign out, clears credentials, and returns the server to authorizing', async () => {
    const h = await createHarness({
      secure: { transport: 'streamable-http', url: 'https://example.test/mcp', headers: {}, oauth: {} },
    }, {
      secure: {
        status: { state: 'connected', tools: 1 },
        tools: [{ name: 'mcp__secure__echo', description: 'Echo text back.' }],
      },
    })
    try {
      await TestRenderer.act(async () => { h.renderer.update(React.createElement(h.component, { view: 'page' })) })
      await clickInCard(h.renderer, 'secure', 'Sign out')
      expect(text(h.renderer)).toContain('Sign out of OAuth for')
      expect(h.actions).toHaveLength(0)

      const confirm = buttons(h.renderer).find(button =>
        JSON.stringify(button.children).includes('Clear credentials and sign out'))
      expect(confirm).toBeDefined()
      await TestRenderer.act(async () => { confirm!.props.onClick() })
      await flush()
      await flush()

      expect(h.actions).toEqual([{ action: 'logout', serverName: 'secure', revision: 'rev-1' }])
      expect(text(h.renderer)).toContain('Cleared OAuth credentials for secure')
      expect(text(h.renderer)).toContain('Waiting for authorization')
      expect(text(h.renderer)).toContain('run /mcp-connector auth secure')
      expect(text(h.renderer)).toContain('Authorize')
    } finally {
      await TestRenderer.act(async () => { h.renderer.unmount() })
      h.restoreFetch()
    }
  }, 30_000)

  it('expands tool details, copies a tool name, and saves server and tool switches', async () => {
    const writeText = vi.fn(async (_name: string) => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const h = await createHarness({
      demo: { transport: 'stdio', command: 'node', args: ['server.js'] },
    }, {
      demo: {
        status: { state: 'connected', tools: 2 },
        tools: [
          {
            name: 'mcp__demo__echo',
            rawName: 'echo',
            description: 'Echo text back.',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
            timeoutMs: 60000,
            taskSupport: 'optional',
            enabled: true,
          },
          {
            name: 'mcp__demo__add',
            rawName: 'add',
            description: 'Add two numbers.',
            inputSchema: { type: 'object', properties: {} },
            timeoutMs: 60000,
            taskSupport: 'required',
            enabled: true,
          },
        ],
      },
    })
    try {
      await TestRenderer.act(async () => { h.renderer.update(React.createElement(h.component, { view: 'page' })) })
      await clickInCard(h.renderer, 'demo', 'View tools')
      expect(text(h.renderer)).toContain('2 of 2 tools enabled')
      expect(text(h.renderer)).not.toContain('Input schema (JSON)')

      await clickInTool(h.renderer, 'mcp__demo__echo', 'Details')
      expect(text(h.renderer)).toContain('Input schema (JSON)')
      expect(text(h.renderer)).toContain('Call timeout')
      expect(text(h.renderer)).toContain('60000 ms')
      expect(text(h.renderer)).toContain('Optional')
      const schema = toolItem(h.renderer, 'mcp__demo__echo').findByType('pre')
      expect(schema.children.join('')).toContain('"text"')

      await clickInTool(h.renderer, 'mcp__demo__echo', 'Copy tool name')
      await flush()
      expect(writeText).toHaveBeenCalledWith('mcp__demo__echo')
      expect(text(h.renderer)).toContain('Copied')
      await clickInTool(h.renderer, 'mcp__demo__echo', 'Hide details')
      expect(text(h.renderer)).not.toContain('Input schema (JSON)')

      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-tool-enabled-mcp__demo__echo').props.onChange({ target: { checked: false } })
      })
      await flush()
      await flush()
      expect(h.calls).toHaveLength(1)
      expect((h.getServers() as Record<string, { disabledTools: string[] }>).demo!.disabledTools).toEqual(['echo'])
      expect(text(h.renderer)).toContain('1 of 2 tools enabled')

      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-server-enabled-demo').props.onChange({ target: { checked: false } })
      })
      await flush()
      await flush()
      expect(h.calls).toHaveLength(2)
      expect((h.getServers() as Record<string, { enabled: boolean }>).demo!.enabled).toBe(false)
      expect(text(h.renderer)).toContain('Disabled demo')
      expect(text(h.renderer)).toContain('disabled')
    } finally {
      await TestRenderer.act(async () => { h.renderer.unmount() })
      h.restoreFetch()
      vi.unstubAllGlobals()
    }
  }, 30_000)

  it('loads and displays server resources and resource templates on demand', async () => {
    const h = await createHarness()
    try {
      await TestRenderer.act(async () => { h.renderer.update(React.createElement(h.component, { view: 'page' })) })
      expect(text(h.renderer)).not.toContain('note://welcome')
      await clickInCard(h.renderer, 'demo', 'View resources')
      await flush()
      await flush()
      expect(text(h.renderer)).toContain('Resources and resource templates')
      expect(text(h.renderer)).toContain('note://welcome')
      expect(text(h.renderer)).toContain('Welcome note')
      expect(text(h.renderer)).toContain('A small Markdown note.')
      expect(text(h.renderer)).toContain('text/markdown')
      expect(text(h.renderer)).toContain('greet://{name}')
      expect(text(h.renderer)).toContain('Resource templates')
      expect(text(h.renderer)).toContain('Parameterized greeting resource.')
      expect(h.actions.some(action => action.action === 'listResources' && action.serverName === 'demo')).toBe(true)

      await clickInCard(h.renderer, 'demo', 'Hide resources')
      expect(text(h.renderer)).not.toContain('note://welcome')
    } finally {
      await TestRenderer.act(async () => { h.renderer.unmount() })
      h.restoreFetch()
    }
  }, 30_000)

  it('loads and displays prompt templates and their arguments on demand', async () => {
    const h = await createHarness()
    try {
      await TestRenderer.act(async () => { h.renderer.update(React.createElement(h.component, { view: 'page' })) })
      expect(text(h.renderer)).not.toContain('Greet a person by name.')
      await clickInCard(h.renderer, 'demo', 'View prompts')
      await flush()
      await flush()
      expect(text(h.renderer)).toContain('Prompts')
      expect(text(h.renderer)).toContain('greeting')
      expect(text(h.renderer)).toContain('Greet a person by name.')
      expect(text(h.renderer)).toContain('Arguments:')
      expect(text(h.renderer)).toContain('name (required)')
      expect(text(h.renderer)).toContain('Who to greet.')
      expect(h.actions.some(action => action.action === 'listPrompts' && action.serverName === 'demo')).toBe(true)

      await clickInCard(h.renderer, 'demo', 'Hide prompts')
      expect(text(h.renderer)).not.toContain('Greet a person by name.')
    } finally {
      await TestRenderer.act(async () => { h.renderer.unmount() })
      h.restoreFetch()
    }
  }, 30_000)

  it('uses theme-aware primary button text and fill tokens for dark-mode contrast', () => {
    const source = readFileSync(CLIENT_PATH, 'utf8')
    expect(source).toContain('background:var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary))')
    expect(source).toContain('color:var(--dsw-alias-label-primary-foreground, #fff)')
    expect(source).not.toContain('mcp-ui-btn-primary { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); color:#fff; }')
  })

  it('exports mcp.json in JSON and YAML, then imports it with the selected mode', async () => {
    const h = await createHarness({
      demo: { transport: 'stdio', command: 'node', args: ['server.js'] },
    })
    try {
      await TestRenderer.act(async () => { h.renderer.update(React.createElement(h.component, { view: 'page' })) })
      await clickNamed(h.renderer, 'Export config')
      await flush()
      await flush()
      expect(text(h.renderer)).toContain('Export format')
      expect(control(h.renderer, 'mcp-ui-transfer-text').props.value).toContain('"mcpServers"')
      expect(control(h.renderer, 'mcp-ui-transfer-text').props.value).toContain('"type": "stdio"')

      await clickNamed(h.renderer, 'YAML')
      await flush()
      await flush()
      expect(control(h.renderer, 'mcp-ui-transfer-text').props.value).toContain('mcpServers:')

      await clickNamed(h.renderer, 'Close')
      expect(text(h.renderer)).not.toContain('Export format')
      await clickNamed(h.renderer, 'Import config')
      expect(text(h.renderer)).toContain('Import mode')

      const importText = JSON.stringify({
        mcpServers: { fresh: { type: 'http', url: 'https://example.test/mcp' } },
      })
      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-transfer-text').props.onChange({ target: { value: importText } })
      })
      await TestRenderer.act(async () => {
        control(h.renderer, 'mcp-ui-import-mode').props.onChange({ target: { value: 'replace' } })
      })
      await clickNamed(h.renderer, 'Parse and import')
      await flush()
      await flush()
      expect((h.getServers() as Record<string, unknown>).fresh).toBeDefined()
      expect((h.getServers() as Record<string, unknown>).demo).toBeUndefined()
      expect(text(h.renderer)).toContain('Imported 1 server(s).')
    } finally {
      await TestRenderer.act(async () => { h.renderer.unmount() })
      h.restoreFetch()
    }
  }, 30_000)
})
