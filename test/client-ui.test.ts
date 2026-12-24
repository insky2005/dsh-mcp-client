/**
 * Renders the Client slot factory with the real React runtime and exercises the
 * server-management form without a browser shell. The slot owner supplies
 * `view: page`; the Client half reads and writes the authenticated admin API.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import React from 'react'
import TestRenderer from 'react-test-renderer'
import type { ReactTestRenderer, ReactTestInstance } from 'react-test-renderer'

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
  renderer: ReactTestRenderer
  calls: Array<{ ops: Array<{ op: string; path: string[]; value: unknown }>; revision: string }>
  getServers(): Record<string, unknown>
  restoreFetch(): void
}

const factory = loadClientFactory()

async function createHarness(initialServers: Record<string, unknown> = {
  demo: { transport: 'stdio', command: 'node', args: ['server.js'] },
}): Promise<Harness> {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  let servers = structuredClone(initialServers)
  let revision = 'rev-1'
  let sequence = 1
  const calls: Harness['calls'] = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input)).toBe('/dsh-mcp-client/admin/servers')
    const response = init?.method === 'POST'
      ? (() => {
          const body = JSON.parse(String(init.body)) as { revision: string; servers: Record<string, unknown> }
          calls.push({ ops: [{ op: 'set', path: ['servers'], value: body.servers }], revision: body.revision })
          if (body.revision !== revision) {
            return new Response(JSON.stringify({ ok: false, error: 'stale revision' }), { status: 409 })
          }
          servers = structuredClone(body.servers)
          sequence += 1
          revision = `rev-${sequence}`
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        })()
      : new Response(JSON.stringify({ revision, servers }), { status: 200 })
    return response
  }) as typeof fetch

  let component: Harness['component'] | undefined
  const plugin = factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected client require: ${name}`)
  })
  plugin.apply({
    effect(fn: () => unknown) { return fn() },
    locale: { register: () => () => {} },
    slots: {
      inject: (_name: string, fn: () => unknown) => fn(),
      register: (_options: unknown, value: Harness['component']) => { component = value; return () => {} },
    },
  })
  if (component === undefined) throw new Error('row config slot did not capture a component')
  let renderer: ReactTestRenderer
  TestRenderer.act(() => {
    renderer = TestRenderer.create(React.createElement(component, { view: 'summary' }))
  })
  // Wait for the initial GET that populates the remote config store.
  await TestRenderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  return {
    component,
    renderer: renderer!,
    calls,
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

describe('MCP server management client page', () => {
  it('renders the summary and server list, then adds, validates, saves, and deletes a server', async () => {
    const h = await createHarness()
    try {
      expect(text(h.renderer)).toContain('Add, edit, or remove MCP servers.')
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
})
