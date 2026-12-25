import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, publicToolName } from '../src/index.js'
import { Config as ConfigSchema, type Config as ConfigShape, type ServerConfig } from '../src/config.js'
import { McpConnection } from '../src/connection.js'
import { answerElicitation, elicitationTimeoutFor } from '../src/elicitation.js'
import type { TaskRecord } from '../src/task-store.js'
import { startOAuthProtectedServer, type FakeOAuthServer } from './oauth-server.js'
import { InMemoryTaskStore } from '@modelcontextprotocol/server/ext/tasks'
import type { UrlConsentRoute, UrlConsentWebServer } from '../src/url-consent.js'
import { SERVER_ADMIN_PATH } from '../src/server-admin.js'
import {
  FAKE_PROMPT_NAMES,
  FAKE_RESOURCE_TEMPLATE,
  FAKE_RESOURCE_URIS,
  FAKE_TOOL_NAMES,
  startFakeHttpServer,
  type FakeHttpServer,
} from './fake-server.js'
import type { AskUserQuestionAnswer, AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { createTestContext, textOf, type TestContext } from './context.js'

const { openUrlMock } = vi.hoisted(() => ({ openUrlMock: vi.fn(async (_url: string) => {}) }))
vi.mock('../src/url-open.js', () => ({ openExternalUrl: openUrlMock }))

beforeEach(() => {
  openUrlMock.mockClear()
})

const FAKE = fileURLToPath(new URL('./fake-server.ts', import.meta.url))
const LEGACY_TASK_SERVER = fileURLToPath(new URL('./legacy-task-server.ts', import.meta.url))

type SchemaResult = { value?: ConfigShape; issues?: Array<{ message: string }> }

function resolveConfig(servers: Record<string, unknown>): ConfigShape {
  const result = (ConfigSchema as unknown as {
    '~standard': { validate(value: unknown): SchemaResult }
  })['~standard'].validate({ servers })
  if (result.issues !== undefined) {
    throw new Error(result.issues.map(issue => issue.message).join('\n'))
  }
  return result.value!
}

function stdioConfig(mode: 'legacy' | 'modern' = 'legacy', extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    transport: 'stdio',
    command: process.execPath,
    args: [FAKE, mode],
    toolCallTimeoutMs: 10_000,
    ...extra,
  }
}

function httpConfig(url: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { transport: 'streamable-http', url, toolCallTimeoutMs: 10_000, ...extra }
}

async function statusText(harness: TestContext): Promise<string> {
  const definition = harness.commands.get('mcp-connector')
  if (definition === undefined) throw new Error('/mcp-connector is not registered')
  const result = await definition.handler({ rawInput: 'status', signal: new AbortController().signal } as never)
  if (result.kind !== 'success') throw new Error(`/mcp-connector status failed: ${result.text}`)
  return result.text ?? ''
}

async function waitForStatus(
  harness: TestContext,
  pattern: RegExp,
  timeoutMs = 5_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  let text = ''
  while (Date.now() < deadline) {
    text = await statusText(harness)
    if (pattern.test(text)) return text
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`status did not match ${pattern}: ${text}`)
}

async function withHttpServer<T>(mode: 'modern' | 'legacy' | 'unauthorized', body: (server: FakeHttpServer) => Promise<T>): Promise<T> {
  const server = await startFakeHttpServer(mode)
  try {
    return await body(server)
  } finally {
    await server.close()
  }
}

async function waitUntil(check: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('condition did not become true in time')
}

async function commandText(harness: TestContext, name: string, rawInput = ''): Promise<string> {
  const definition = harness.commands.get(name)
  if (definition === undefined) throw new Error(`/${name} is not registered`)
  const result = await definition.handler({ rawInput, signal: new AbortController().signal } as never)
  if (result.kind !== 'success') throw new Error(`/${name} failed: ${result.text}`)
  return result.text ?? ''
}

/** Small storageDomain substitute: one durable string->record table shared across harnesses. */
function createMemoryTaskStorage(): {
  storageDomain: { open(spec: unknown): Promise<unknown> }
  records: () => TaskRecord[]
} {
  const tasks = new Map<string, TaskRecord>()
  const table = {
    get: (key: string) => tasks.get(key),
    entries: () => tasks.entries(),
    keys: () => tasks.keys(),
    get size() { return tasks.size },
    put: async (key: string, value: TaskRecord) => { tasks.set(key, value) },
    delete: async (key: string) => tasks.delete(key),
    update: async () => { throw new Error('not used by the task store') },
  }
  return {
    storageDomain: {
      async open(_spec: unknown) {
        return {
          name: 'dsh_mcp_client_tasks',
          table: (_name: string) => table,
          close: async () => undefined,
        }
      },
    },
    records: () => [...tasks.values()],
  }
}

function createMemoryTaskRecordStore(): {
  store: { get(key: string): TaskRecord | undefined; list(): TaskRecord[]; set(record: TaskRecord): Promise<void> }
  records: () => TaskRecord[]
} {
  const records = new Map<string, TaskRecord>()
  return {
    store: {
      get: key => records.get(key),
      list: () => [...records.values()],
      set: async record => { records.set(record.key, record) },
    },
    records: () => [...records.values()],
  }
}

function createUserQuestionsService(
  respond: (request: AskUserQuestionRequest) => AskUserQuestionAnswer | Promise<AskUserQuestionAnswer>,
): { requests: AskUserQuestionRequest[]; service: { ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> } } {
  const requests: AskUserQuestionRequest[] = []
  return {
    requests,
    service: {
      async ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> {
        requests.push(request)
        return await respond(request)
      },
    },
  }
}

const TEST_AGENT = { id: 'test-agent' } as const

interface FakeConsentWebServer {
  server: UrlConsentWebServer
  routes: UrlConsentRoute[]
  open(href: string): { status: number; location?: string }
  /** Let `webserver/request` middleware (used by OAuth's pre-routing callback) receive fake navigations. */
  attach(harness: TestContext): void
}

/** A small webServer stand-in for exercising real UrlConsentBroker links. */
function createConsentWebServer(origin = 'http://127.0.0.1:4321'): FakeConsentWebServer {
  const routes: UrlConsentRoute[] = []
  let emitRequest: ((...args: unknown[]) => void) | undefined
  return {
    routes,
    server: {
      getOrigin: () => origin,
      register(route) {
        routes.push(route)
        return () => {
          const index = routes.indexOf(route)
          if (index >= 0) routes.splice(index, 1)
        }
      },
    },
    attach(harness) {
      emitRequest = (...args) => harness.emit('webserver/request', ...args)
    },
    open(href) {
      const target = new URL(href)
      const route = routes.find(item => target.pathname.startsWith(item.path))
      let status = 0
      let location: string | undefined
      const response = {
        writeHead(code: number, headers?: Record<string, string>) {
          status = code
          location = headers?.Location ?? headers?.location
          return this
        },
        end() { return this },
      } as unknown as ServerResponse
      const request = { url: `${target.pathname}${target.search}`, method: 'GET', headers: { host: target.host } } as IncomingMessage
      if (route !== undefined) {
        route.handler(request, response)
      } else if (emitRequest !== undefined) {
        let nextCalled = false
        emitRequest(request, response, async () => { nextCalled = true })
        if (status === 0 && nextCalled) throw new Error(`no URL consent route for ${href}`)
      } else {
        throw new Error(`no URL consent route for ${href}`)
      }
      return { status, ...location === undefined ? {} : { location } }
    },
  }
}

function elicitFormAnswers(): AskUserQuestionAnswer {
  return {
    answers: [
      { id: 'name', selected: [], custom: 'Ada' },
      { id: 'count', selected: [], custom: '3' },
      { id: 'color', selected: ['Blue'] },
      { id: 'approved', selected: ['Yes'] },
      { id: 'tags', selected: ['b', 'c'] },
      { id: 'comment', selected: [], custom: 'looks good' },
    ],
  }
}

/** HTTP proxy that can refuse connections while keeping the backend task store alive. */
function createSwitchableProxy(targetUrl: string, requiredHeaders: Record<string, string> = {}): Promise<{
  url: string
  disable(): void
  enable(): void
  close(): Promise<void>
}> {
  const target = new URL(targetUrl)
  const sockets = new Set<Socket>()
  let available = true
  const server = createServer((req, res) => {
    void (async () => {
      if (!available) {
        res.writeHead(503, { 'content-type': 'text/plain' })
        res.end('proxy unavailable')
        return
      }
      for (const [name, value] of Object.entries(requiredHeaders)) {
        if (req.headers[name.toLowerCase()] !== value) {
          res.writeHead(401, { 'www-authenticate': 'Bearer realm="template-test"' })
          res.end('unauthorized')
          return
        }
      }
      try {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
        const headers = new Headers()
        for (const [name, value] of Object.entries(req.headers)) {
          if (value === undefined || ['host', 'connection', 'content-length'].includes(name)) continue
          if (Array.isArray(value)) for (const item of value) headers.append(name, item)
          else headers.set(name, value)
        }
        const method = req.method ?? 'GET'
        const abort = new AbortController()
        req.once('close', () => abort.abort())
        const response = await fetch(new URL(req.url ?? '/', target.origin), {
          method,
          headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : Buffer.concat(chunks),
          signal: abort.signal,
        })
        res.statusCode = response.status
        response.headers.forEach((value, name) => {
          if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(name)) {
            res.setHeader(name, value)
          }
        })
        res.flushHeaders()
        if (response.body !== null) {
          const reader = response.body.getReader()
          try {
            for (;;) {
              const chunk = await reader.read()
              if (chunk.done) break
              res.write(Buffer.from(chunk.value))
            }
          } finally {
            reader.releaseLock()
          }
        }
        res.end()
      } catch (error) {
        res.statusCode = 502
        res.end(String(error))
      }
    })()
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        disable: () => {
          available = false
          for (const socket of sockets) socket.destroy()
        },
        enable: () => { available = true },
        close: async () => {
          for (const socket of sockets) socket.destroy()
          await new Promise<void>((done) => server.close(() => done()))
        },
      })
    })
  })
}

interface QueuedPromptMessage {
  role?: string
  source?: Record<string, unknown>
  content?: Array<{ type?: string; text?: string }>
}

async function runPromptCommand(
  harness: TestContext,
  rawInput: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<{ result: Awaited<ReturnType<NonNullable<ReturnType<TestContext['commands']['get']>>['handler']>>; queued: QueuedPromptMessage[] }> {
  const definition = harness.commands.get('mcp-connector')
  if (definition === undefined) throw new Error('/mcp-connector is not registered')
  const queued: QueuedPromptMessage[] = []
  const agent = { followup(message: unknown) { queued.push(message as QueuedPromptMessage) } }
  const result = await definition.handler({ agent, rawInput: `prompt ${rawInput}`, signal } as never)
  return { result, queued }
}

describe('stdio server', () => {
  it('connects, lists tools under mcp__ names, calls them, and handles isError', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      expect(await statusText(h)).toContain(`demo: connected, ${FAKE_TOOL_NAMES.length} tools`)

      expect(h.tools.has('mcp__demo__echo')).toBe(true)
      expect(h.tools.has('mcp__demo__dotted_name')).toBe(false)
      expect(h.tools.has(publicToolName('demo', 'dotted.name'))).toBe(true)

      const echoed = await h.invoke('mcp__demo__echo', { text: 'hello' })
      expect(textOf(echoed)).toBe('echo:hello')

      const structured = await h.invoke('mcp__demo__structured', { value: 21 })
      expect(structured).toMatchObject({ structuredContent: { double: 42 } })

      const failed = await h.invoke('mcp__demo__fail').then(
        () => { throw new Error('expected the isError result to reject') },
        (error: unknown) => error as Error & { code?: string },
      )
      expect(failed.message).toContain('intentional tool failure')
      expect(failed.code).toBe('MCP_TOOL_ERROR')
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('negotiates 2026-07-28 with a modern-only stdio server and 2025-11-25 with a legacy server', async () => {
    const modern = new McpConnection('modern', resolveConfig({ modern: stdioConfig('modern') }).servers.modern as ServerConfig)
    try {
      const tools = await modern.connect()
      expect(tools).toHaveLength(FAKE_TOOL_NAMES.length)
      expect(modern.protocolVersion).toBe('2026-07-28')
    } finally {
      await modern.dispose()
    }

    const legacy = new McpConnection('legacy', resolveConfig({ legacy: stdioConfig('legacy') }).servers.legacy as ServerConfig)
    try {
      await legacy.connect()
      expect(legacy.protocolVersion).toBe('2025-11-25')
    } finally {
      await legacy.dispose()
    }
  }, 30_000)

  it('handles a server whose tool list is empty', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({
      empty: { ...stdioConfig('legacy'), args: [FAKE, 'legacy', 'empty'] },
    }))
    try {
      expect(await statusText(h)).toContain('empty: connected, 0 tools')
      expect(h.tools.size).toBe(0)
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('streamable-http server', () => {
  it('connects a modern HTTP endpoint and calls its tools', async () => {
    await withHttpServer('modern', async (server) => {
      const h = createTestContext()
      await apply(h.ctx, resolveConfig({ remote: httpConfig(server.url) }))
      try {
        expect(await statusText(h)).toContain(`remote: connected, ${FAKE_TOOL_NAMES.length} tools`)
        const value = await h.invoke('mcp__remote__echo', { text: 'remote' })
        expect(textOf(value)).toBe('echo:remote')
      } finally {
        await h.dispose()
      }
    })
  }, 30_000)

  it('negotiates 2026-07-28 over modern HTTP and still connects a 2025 HTTP server', async () => {
    await withHttpServer('modern', async (server) => {
      const connection = new McpConnection('remote', resolveConfig({ remote: httpConfig(server.url) }).servers.remote as ServerConfig)
      try {
        await connection.connect()
        expect(connection.protocolVersion).toBe('2026-07-28')
      } finally {
        await connection.dispose()
      }
    })

    await withHttpServer('legacy', async (server) => {
      const h = createTestContext()
      await apply(h.ctx, resolveConfig({ remote: httpConfig(server.url) }))
      try {
        expect(await statusText(h)).toContain(`remote: connected, ${FAKE_TOOL_NAMES.length} tools`)
        const value = await h.invoke('mcp__remote__add', { a: 2, b: 3 })
        expect(textOf(value)).toBe('5')
      } finally {
        await h.dispose()
      }
    })
  }, 30_000)

  it('surfaces a 401 as a readable failed status without breaking activation', async () => {
    await withHttpServer('unauthorized', async (server) => {
      const h = createTestContext()
      await apply(h.ctx, resolveConfig({ remote: httpConfig(server.url, { reconnect: { enabled: false } }) }))
      try {
        const text = await statusText(h)
        expect(text).toMatch(/^remote: failed: /m)
        expect(text).toMatch(/401|Unauthorized|unauthorized/i)
        expect(h.tools.size).toBe(0)
      } finally {
        await h.dispose()
      }
    })
  }, 30_000)

  it('keeps other servers working when one HTTP endpoint is unreachable', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({
      down: httpConfig('http://127.0.0.1:1/mcp', { reconnect: { enabled: false } }),
      demo: stdioConfig('legacy'),
    }))
    try {
      const text = await statusText(h)
      expect(text).toMatch(/^down: failed: .+/m)
      expect(text).toContain(`demo: connected, ${FAKE_TOOL_NAMES.length} tools`)
      expect([...h.tools.keys()].every(name => name.startsWith('mcp__demo__'))).toBe(true)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'still alive' }))).toBe('echo:still alive')
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('mixed transports', () => {
  it('runs a stdio server and a streamable-http server side by side', async () => {
    await withHttpServer('modern', async (server) => {
      const h = createTestContext()
      await apply(h.ctx, resolveConfig({
        local: stdioConfig('legacy'),
        remote: httpConfig(server.url),
      }))
      try {
        const text = await statusText(h)
        expect(text).toContain(`local: connected, ${FAKE_TOOL_NAMES.length} tools`)
        expect(text).toContain(`remote: connected, ${FAKE_TOOL_NAMES.length} tools`)
        expect(textOf(await h.invoke('mcp__local__echo', { text: 'L' }))).toBe('echo:L')
        expect(textOf(await h.invoke('mcp__remote__echo', { text: 'R' }))).toBe('echo:R')
        expect(h.tools.size).toBe(FAKE_TOOL_NAMES.length * 2)
      } finally {
        await h.dispose()
      }
    })
  }, 30_000)
})

describe('timeouts and cancellation', () => {
  it('rejects a timed-out call with a readable error and keeps the connection usable', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({
      demo: stdioConfig('legacy', { toolCallTimeoutMs: 120 }),
    }))
    try {
      const start = Date.now()
      const error = await h.invoke('mcp__demo__slow', { ms: 5000 }).then(
        () => new Error('expected timeout'),
        (reason: unknown) => reason as Error,
      )
      expect(error.message).toContain('mcp-client(demo)')
      expect(error.message).toContain('"slow"')
      expect(error.message).toContain('timed out after 120 ms')
      expect(Date.now() - start).toBeLessThan(2000)

      // The connection is still usable after a failed call.
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'after-timeout' }))).toBe('echo:after-timeout')
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('forwards caller cancellation and leaves no dangling work', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const controller = new AbortController()
      const pending = h.invoke('mcp__demo__slow', { ms: 5000 }, controller.signal)
      setTimeout(() => controller.abort(new Error('test cancelled')), 30)

      await expect(pending).rejects.toThrow(/was cancelled/)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'after-cancel' }))).toBe('echo:after-cancel')
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('lifecycle', () => {
  it('removes tools and the command and closes the stdio child on unload', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    const pid = Number(textOf(await h.invoke('mcp__demo__pid')))
    expect(pid).toBeGreaterThan(0)
    expect(h.tools.size).toBe(FAKE_TOOL_NAMES.length)
    expect(h.commands.has('mcp-connector')).toBe(true)

    await h.dispose()

    expect(h.tools.size).toBe(0)
    expect(h.commands.size).toBe(0)
    await waitUntil(() => {
      try {
        process.kill(pid, 0)
        return false
      } catch {
        return true
      }
    }, 5000)
  }, 30_000)

  it('reports a failed status and readable call errors after a drop with reconnect disabled', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy', { reconnect: { enabled: false } }) }))
    try {
      const pid = Number(textOf(await h.invoke('mcp__demo__pid')))
      expect(pid).toBeGreaterThan(0)
      process.kill(pid, 'SIGKILL')

      let text = ''
      for (let attempt = 0; attempt < 60; attempt += 1) {
        text = await statusText(h)
        if (/^demo: failed: /m.test(text)) break
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      expect(text).toMatch(/^demo: failed: /m)
      expect(text).toContain('connection closed')

      const error = await h.invoke('mcp__demo__echo', { text: 'after-crash' }).then(
        () => undefined,
        (reason: unknown) => reason as Error,
      )
      expect(error).toBeDefined()
      expect(error!.message).toContain('mcp-client(demo)')
      expect(error!.message).toContain('"echo"')
      expect(error!.message).toContain('cannot run')
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('rejects unload-time calls through disposed tool definitions', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    const echo = h.tools.get('mcp__demo__echo')!
    await h.dispose()
    await expect(echo.execute({ text: 'gone' }, { signal: new AbortController().signal } as never))
      .rejects.toThrow(/cannot run|not connected|closed/i)
  }, 30_000)
})

describe('resources', () => {
  it('registers a provider and lists resources, templates and reads text, blob and template content', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      expect(h.resourceProviders.has('demo')).toBe(true)

      const listed = await h.requestResource('demo', { method: 'resources/list' }) as {
        resources: Array<{ uri: string; mimeType?: string }>
      }
      expect(listed.resources).toHaveLength(FAKE_RESOURCE_URIS.length)
      expect(listed.resources).toEqual(expect.arrayContaining([
        expect.objectContaining({ uri: 'note://welcome', mimeType: 'text/markdown' }),
        expect.objectContaining({ uri: 'blob://tiny' }),
      ]))

      const templates = await h.requestResource('demo', { method: 'resources/templates/list' }) as {
        resourceTemplates: Array<{ uriTemplate: string }>
      }
      expect(templates.resourceTemplates).toEqual(expect.arrayContaining([
        expect.objectContaining({ uriTemplate: FAKE_RESOURCE_TEMPLATE }),
      ]))

      const note = await h.requestResource('demo', { method: 'resources/read', uri: 'note://welcome' }) as {
        contents: Array<{ uri: string; mimeType?: string; text?: string }>
      }
      expect(note.contents[0]).toMatchObject({ uri: 'note://welcome', mimeType: 'text/markdown' })
      expect(note.contents[0]!.text).toContain('Welcome')

      const blob = await h.requestResource('demo', { method: 'resources/read', uri: 'blob://tiny' }) as {
        contents: Array<{ blob?: string }>
      }
      expect(blob.contents[0]!.blob).toBe(Buffer.from('binary-data').toString('base64'))

      const greeting = await h.requestResource('demo', { method: 'resources/read', uri: 'greeting://Ada' }) as {
        contents: Array<{ text?: string }>
      }
      expect(greeting.contents[0]!.text).toBe('Hello, Ada!')
    } finally {
      await h.dispose()
    }

    // The provider registration is effect-owned and disappears with the plugin.
    expect(h.resourceProviders.size).toBe(0)
  }, 30_000)

  it('surfaces resource read failures with server and method context', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const error = await h.requestResource('demo', { method: 'resources/read', uri: 'broken://resource' }).then(
        () => undefined,
        (reason: unknown) => reason as Error,
      )
      expect(error).toBeDefined()
      expect(error!.message).toContain('mcp-client(demo)')
      expect(error!.message).toContain('resources/read')
      expect(error!.message).toContain('intentional resource failure')

      // A failed read does not break the connection for later resource calls.
      const listed = await h.requestResource('demo', { method: 'resources/list' }) as { resources: unknown[] }
      expect(listed.resources.length).toBe(FAKE_RESOURCE_URIS.length)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('times out and cancels resource requests without leaving them pending', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy', { toolCallTimeoutMs: 120 }) }))
    try {
      const start = Date.now()
      const error = await h.requestResource('demo', { method: 'resources/read', uri: 'slow://wait' }).then(
        () => undefined,
        (reason: unknown) => reason as Error,
      )
      expect(error!.message).toContain('timed out after 120 ms')
      expect(Date.now() - start).toBeLessThan(2000)

      const controller = new AbortController()
      const pending = h.requestResource('demo', { method: 'resources/read', uri: 'slow://wait' }, controller.signal)
      setTimeout(() => controller.abort(new Error('test cancelled')), 20)
      await expect(pending).rejects.toThrow(/was cancelled/)

      const listed = await h.requestResource('demo', { method: 'resources/list' }) as { resources: unknown[] }
      expect(listed.resources.length).toBe(FAKE_RESOURCE_URIS.length)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('returns empty lists for a server without the resources capability', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({
      demo: { ...stdioConfig('legacy'), args: [FAKE, 'legacy', 'no-resources'] },
    }))
    try {
      expect(h.resourceProviders.has('demo')).toBe(true)
      expect(await h.requestResource('demo', { method: 'resources/list' })).toEqual({ resources: [] })
      expect(await h.requestResource('demo', { method: 'resources/templates/list' }))
        .toEqual({ resourceTemplates: [] })

      const error = await h.requestResource('demo', { method: 'resources/read', uri: 'note://welcome' }).then(
        () => undefined,
        (reason: unknown) => reason as Error,
      )
      expect(error).toBeDefined()
      expect(error!.message).toContain('mcp-client(demo)')
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('still works when the optional mcpResources service is not mounted', async () => {
    const h = createTestContext({ resources: false })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      expect(h.resourceProviders.size).toBe(0)
      expect(h.tools.size).toBe(FAKE_TOOL_NAMES.length)
      expect(await statusText(h)).toContain(`demo: connected, ${FAKE_TOOL_NAMES.length} tools`)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('rolls back tools when a resource provider with the same server name already exists', async () => {
    const h = createTestContext()
    const blocker = { request: async () => ({}) } as never
    h.resourceProviders.set('demo', blocker)

    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const text = await statusText(h)
      expect(text).toMatch(/^demo: conflict — /m)
      expect(text).toContain('资源注册冲突')
      expect([...h.tools.keys()]).toEqual([])
      expect(h.warnings.some(line => line.includes('资源注册冲突'))).toBe(true)
      expect(h.resourceProviders.get('demo')).toBe(blocker)
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('prompts', () => {
  it('fetches a prompt, queues a user message with source metadata, and does not register a model tool', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const beforeTools = new Set(h.tools.keys())
      const { result, queued } = await runPromptCommand(h, ' demo greeting {"name":"Ada"}')

      expect(result.kind).toBe('success')
      expect(result.text).toContain('greeting')
      expect(result.text).toContain('demo')
      expect(queued).toHaveLength(1)

      const message = queued[0]!
      expect(message.role).toBe('user')
      expect(message.source).toMatchObject({
        kind: 'mcp-prompt',
        server: 'demo',
        prompt: 'greeting',
        arguments: { name: 'Ada' },
      })
      const text = message.content?.map(block => block.text ?? '').join('\n') ?? ''
      expect(text).toContain('MCP prompt "greeting" from server "demo"')
      expect(text).toContain('[user]')
      expect(text).toContain('Hello, Ada!')

      // Prompts are user-triggered messages, never model tools.
      expect(h.tools.size).toBe(beforeTools.size)
      expect(h.tools.has('mcp-prompt')).toBe(false)
      expect([...h.tools.keys()].some(name => name.includes('prompt'))).toBe(false)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('preserves the role labels and order of multi-message prompts', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const { queued } = await runPromptCommand(h, 'demo multi')
      const text = queued[0]?.content?.[0]?.text ?? ''
      expect(text.indexOf('[user]\nFirst user line.')).toBeGreaterThanOrEqual(0)
      expect(text.indexOf('[assistant]\nAssistant line.')).toBeGreaterThan(text.indexOf('First user line.'))
      expect(text.indexOf('[user]\nLast user line.')).toBeGreaterThan(text.indexOf('Assistant line.'))
      expect(queued[0]?.source?.arguments).toBeUndefined()
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('renders non-text prompt content as readable placeholders instead of raw base64', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const { queued } = await runPromptCommand(h, 'demo rich')
      const text = queued[0]?.content?.[0]?.text ?? ''
      expect(text).toContain('[image content not attached: image/png,')
      expect(text).not.toContain('iVBORw0KGgo')
      expect(text).toContain('[resource link: Welcome note <note://welcome>, text/markdown — A note]')
      expect(text).toContain('[embedded resource note://welcome]\nembedded text')
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('lists prompts when only a server is supplied', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const { result, queued } = await runPromptCommand(h, 'demo')
      expect(result.kind).toBe('success')
      for (const name of FAKE_PROMPT_NAMES) expect(result.text).toContain(name)
      expect(result.text).toContain('name (required)')
      expect(queued).toHaveLength(0)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('returns readable command errors for bad usage, arguments and unavailable servers', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const empty = await runPromptCommand(h, '')
      expect(empty.result.kind).toBe('error')
      expect(empty.result.text).toContain('Usage: /mcp-connector prompt')

      const badJson = await runPromptCommand(h, 'demo greeting not-json')
      expect(badJson.result.kind).toBe('error')
      expect(badJson.result.text).toContain('invalid JSON arguments')

      const badShape = await runPromptCommand(h, 'demo greeting []')
      expect(badShape.result.kind).toBe('error')
      expect(badShape.result.text).toContain('JSON object')

      const badValue = await runPromptCommand(h, 'demo greeting {"name":5}')
      expect(badValue.result.kind).toBe('error')
      expect(badValue.result.text).toContain('must be a string')

      const unknownServer = await runPromptCommand(h, 'nope greeting')
      expect(unknownServer.result.kind).toBe('error')
      expect(unknownServer.result.text).toContain('not available')
      expect(unknownServer.result.text).toContain('demo')

      const unknownPrompt = await runPromptCommand(h, 'demo missing')
      expect(unknownPrompt.result.kind).toBe('error')
      expect(unknownPrompt.result.text).toContain('mcp-client(demo)')
      expect(unknownPrompt.result.text).toContain('missing')
      expect(unknownPrompt.queued).toHaveLength(0)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('handles a server without prompts capability and removes the command on unload', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({
      demo: { ...stdioConfig('legacy'), args: [FAKE, 'legacy', 'no-prompts'] },
    }))
    try {
      const listed = await runPromptCommand(h, 'demo')
      expect(listed.result.kind).toBe('success')
      expect(listed.result.text).toContain('has no prompts')

      const requested = await runPromptCommand(h, 'demo greeting {"name":"Ada"}')
      expect(requested.result.kind).toBe('error')
      expect(requested.result.text).toContain('mcp-client(demo)')
      expect(requested.queued).toHaveLength(0)
    } finally {
      await h.dispose()
    }
    expect(h.commands.has('mcp-connector')).toBe(false)
  }, 30_000)
})

describe('elicitation', () => {
  it('answers a 2026-07-28 input_required form elicitation through userQuestions', async () => {
    const questions = createUserQuestionsService(() => elicitFormAnswers())
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('modern') }))
    try {
      const value = await h.invoke('mcp__demo__elicit_form')
      expect(questions.requests).toHaveLength(1)

      const request = questions.requests[0]!
      expect(request.agent).toBe(TEST_AGENT)
      expect((request as { timeoutMs?: number }).timeoutMs).toBe(360_000)
      expect(request.signal).toBeInstanceOf(AbortSignal)
      expect(request.questions.map(question => question.id)).toEqual([
        'name', 'count', 'color', 'approved', 'tags', 'comment',
      ])

      const byId = new Map(request.questions.map(question => [question.id, question]))
      expect(byId.get('name')!.question).toContain('Please fill in the form.')
      expect(byId.get('name')!.question).toContain('Your name')
      expect(byId.get('name')!.detail).toBe('Name to greet')
      expect(byId.get('count')!.question).toContain('Count')
      expect(byId.get('count')!.options).toBeUndefined()
      expect(byId.get('color')!.options).toEqual([{ label: 'Red' }, { label: 'Blue' }])
      expect(byId.get('approved')!.options).toEqual([{ label: 'Yes' }, { label: 'No' }])
      expect(byId.get('tags')!.multiSelect).toBe(true)
      expect(byId.get('tags')!.options).toEqual([{ label: 'a' }, { label: 'b' }, { label: 'c' }])
      expect(byId.get('tags')!.question).toContain('(optional)')
      expect(byId.get('comment')!.question).toContain('(optional)')

      const parsed = JSON.parse(textOf(value)) as {
        state: string
        view: { kind: string; action: string; content: Record<string, unknown> }
      }
      expect(parsed.state).toBe('stage=form')
      expect(parsed.view.kind).toBe('elicit')
      expect(parsed.view.action).toBe('accept')
      expect(parsed.view.content).toEqual({
        name: 'Ada',
        count: 3,
        color: 'blue',
        approved: true,
        tags: ['b', 'c'],
        comment: 'looks good',
      })
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('declines instead of accepting when a required form field is unanswered', async () => {
    const questions = createUserQuestionsService(() => ({ answers: [] }))
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('modern') }))
    try {
      const value = await h.invoke('mcp__demo__elicit_form')
      const parsed = JSON.parse(textOf(value)) as { view: { kind: string; action: string } }
      expect(parsed.view.kind).toBe('elicit')
      expect(parsed.view.action).toBe('decline')
      expect(questions.requests).toHaveLength(1)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('answers a legacy 2025 elicitation/create request through the same question flow', async () => {
    const questions = createUserQuestionsService(() => elicitFormAnswers())
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const value = await h.invoke('mcp__demo__elicit_form')
      const result = JSON.parse(textOf(value)) as { action: string; content: Record<string, unknown> }
      expect(result.action).toBe('accept')
      expect(result.content).toEqual({
        name: 'Ada',
        count: 3,
        color: 'blue',
        approved: true,
        tags: ['b', 'c'],
        comment: 'looks good',
      })
      expect(questions.requests).toHaveLength(1)
      expect(questions.requests[0]!.questions).toHaveLength(6)
      expect(questions.requests[0]!.agent).toBe(TEST_AGENT)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('runs two successful MRTR rounds and preserves requestState across them', async () => {
    let round = 0
    const questions = createUserQuestionsService(() => {
      round += 1
      return round === 1
        ? { answers: [{ id: 'confirm', selected: ['Yes'] }] }
        : { answers: [{ id: 'value', selected: [], custom: 'round-two' }] }
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('modern') }))
    try {
      const value = await h.invoke('mcp__demo__elicit_twice')
      expect(questions.requests).toHaveLength(2)
      expect(questions.requests[0]!.questions[0]!.id).toBe('confirm')
      expect(questions.requests[1]!.questions[0]!.id).toBe('value')

      const parsed = JSON.parse(textOf(value)) as {
        first: { confirm?: boolean }
        second: { kind: string; action: string; content?: Record<string, unknown> }
      }
      expect(parsed.first.confirm).toBe(true)
      expect(parsed.second.kind).toBe('elicit')
      expect(parsed.second.action).toBe('accept')
      expect(parsed.second.content).toEqual({ value: 'round-two' })
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('stops an input_required loop at the SDK round cap', async () => {
    const questions = createUserQuestionsService(() => ({
      answers: [{ id: 'confirm', selected: ['Yes'] }],
    }))
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('modern') }))
    try {
      const error = await h.invoke('mcp__demo__elicit_loop').then(
        () => { throw new Error('expected the round cap to fail the call') },
        (reason: unknown) => reason as Error,
      )
      expect(error.message).toContain('after 10 rounds')
      expect(questions.requests).toHaveLength(10)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('uses max(minimum, questionCount * perQuestion) for the elicitation budget', () => {
    expect(elicitationTimeoutFor(1, { minimumMs: 300_000, perQuestionMs: 60_000 })).toBe(300_000)
    expect(elicitationTimeoutFor(5, { minimumMs: 300_000, perQuestionMs: 60_000 })).toBe(300_000)
    expect(elicitationTimeoutFor(6, { minimumMs: 300_000, perQuestionMs: 60_000 })).toBe(360_000)
    expect(elicitationTimeoutFor(2, { minimumMs: 100, perQuestionMs: 150 })).toBe(300)
  })

  it('pauses the tool deadline while the user is answering an elicitation', async () => {
    const questions = createUserQuestionsService(async () => {
      await new Promise(resolve => setTimeout(resolve, 220))
      return elicitFormAnswers()
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({
      demo: stdioConfig('modern', {
        toolCallTimeoutMs: 80,
        elicitationTimeoutMs: 1000,
        elicitationQuestionTimeoutMs: 10,
      }),
    }))
    try {
      const value = await h.invoke('mcp__demo__elicit_form')
      const parsed = JSON.parse(textOf(value)) as {
        view: { action: string; content: Record<string, unknown> }
      }
      expect(parsed.view.action).toBe('accept')
      expect(parsed.view.content).toEqual({
        name: 'Ada', count: 3, color: 'blue', approved: true, tags: ['b', 'c'], comment: 'looks good',
      })
      expect((questions.requests[0] as { timeoutMs?: number }).timeoutMs).toBe(1000)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('rejects non-https URL-mode elicitation before asking the user', async () => {
    let asked = false
    const pending = answerElicitation(
      {
        method: 'elicitation/create',
        params: { mode: 'url', message: 'Open a page', elicitationId: 'e1', url: 'http://example.test' },
      } as never,
      new AbortController().signal,
      {
        ask: async () => {
          asked = true
          return { answers: [] }
        },
      },
    )
    await expect(pending).rejects.toThrow(/https URL/)
    expect(asked).toBe(false)
  })

  it('answers modern URL-mode elicitation with the Accept option and a consent link', async () => {
    const webServer = createConsentWebServer()
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      return { answers: [{ id: question.id, selected: [question.options![0]!.label] }] }
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT, webServer: webServer.server })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('modern') }))
    try {
      const value = await h.invoke('mcp__demo__elicit_url')
      // The server re-issues the same URL once while the out-of-band flow is
      // pending; prior consent must carry over without another prompt.
      expect(questions.requests).toHaveLength(1)
      expect(openUrlMock).toHaveBeenCalledTimes(1)
      expect(openUrlMock).toHaveBeenCalledWith('https://example.test/authorize')
      const question = questions.requests[0]!.questions[0]!
      expect(question.header).toBe('MCP server “demo” wants to open a URL')
      expect(question.question).toBe('Please open the authorization page.')
      expect(question.detail).toContain('[https://example.test/authorize](<http://127.0.0.1:4321/dsh-mcp-client/url-consent/')
      expect(question.options?.map(option => option.label)).toEqual(['Accept', 'Decline'])

      const parsed = JSON.parse(textOf(value)) as {
        state: string
        view: { kind: string; action: string }
      }
      expect(parsed.state).toBe('completed')
      expect(parsed.view.kind).toBe('elicit')
      expect(parsed.view.action).toBe('accept')
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('treats clicking the URL consent link as the answer and completes without Accept', async () => {
    const webServer = createConsentWebServer()
    let clickResult: { status: number; location?: string } | undefined
    let questionSignal: AbortSignal | undefined
    let questionDetail: string | undefined
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      questionSignal = request.signal
      questionDetail = question.detail
      const link = /\]\(<([^>]+)>\)/.exec(question.detail ?? '')?.[1]
      if (link === undefined) throw new Error('URL consent link is missing')
      queueMicrotask(() => { clickResult = webServer.open(link) })
      return new Promise<AskUserQuestionAnswer>((_resolve, reject) => {
        if (request.signal === undefined) {
          reject(new Error('question request has no signal'))
          return
        }
        request.signal.addEventListener('abort', () => reject(new Error('question closed')), { once: true })
      })
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT, webServer: webServer.server })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('modern') }))
    try {
      const value = await h.invoke('mcp__demo__elicit_url')
      expect(questions.requests).toHaveLength(1)
      expect(clickResult).toEqual({ status: 302, location: 'https://example.test/authorize' })
      expect(openUrlMock).not.toHaveBeenCalled()
      expect(questionSignal?.aborted).toBe(true)
      const parsed = JSON.parse(textOf(value)) as {
        state: string
        view: { kind: string; action: string }
      }
      expect(parsed.state).toBe('completed')
      expect(parsed.view.kind).toBe('elicit')
      expect(parsed.view.action).toBe('accept')

      // A consent link is one-shot; reloading it cannot replay the answer.
      const link = /\]\(<([^>]+)>\)/.exec(questionDetail ?? '')![1]!
      expect(webServer.open(link).status).toBe(404)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('extends the tool deadline after URL consent so the server can wait for out-of-band completion', async () => {
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      return { answers: [{ id: question.id, selected: [question.options![0]!.label] }] }
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({
      demo: stdioConfig('modern', {
        toolCallTimeoutMs: 80,
        elicitationTimeoutMs: 2000,
        elicitationQuestionTimeoutMs: 10,
      }),
    }))
    try {
      const value = await h.invoke('mcp__demo__elicit_url')
      expect((JSON.parse(textOf(value)) as { state: string }).state).toBe('completed')
      expect(questions.requests).toHaveLength(1)
      expect(openUrlMock).toHaveBeenCalledTimes(1)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('declines URL-mode elicitation when the user chooses Decline', async () => {
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      return { answers: [{ id: question.id, selected: [question.options![1]!.label] }] }
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('modern') }))
    try {
      const value = await h.invoke('mcp__demo__elicit_url')
      const parsed = JSON.parse(textOf(value)) as { view: { kind: string; action: string } }
      expect(parsed.view.kind).toBe('elicit')
      expect(parsed.view.action).toBe('decline')
      expect(openUrlMock).not.toHaveBeenCalled()
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('answers legacy URL-mode elicitation and shows the waiting-for-completion prompt', async () => {
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      if (question.id === 'mcp-elicitation-url-waiting') {
        // Hold the waiting prompt open until the completion notification
        // closes it, as the real DSH question panel would.
        return new Promise<AskUserQuestionAnswer>((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('waiting prompt closed')), { once: true })
        })
      }
      return { answers: [{ id: question.id, selected: [question.options![0]!.label] }] }
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const value = await h.invoke('mcp__demo__elicit_url')
      const result = JSON.parse(textOf(value)) as { action: string }
      expect(result.action).toBe('accept')
      expect(questions.requests).toHaveLength(2)
      expect(openUrlMock).toHaveBeenCalledTimes(1)
      expect(openUrlMock).toHaveBeenCalledWith('https://example.test/authorize')
      const waiting = questions.requests[1]!.questions[0]!
      expect(waiting.header).toBe('MCP server “demo” — waiting for completion')
      expect(waiting.question).toBe('Please open the authorization page.')
      expect(waiting.detail).toContain('Waiting for the server to confirm completion…')
      expect(waiting.options?.map(option => option.label)).toEqual(['Reopen URL', 'Cancel tool call'])
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('cancels the in-flight tool call when the waiting panel is closed', async () => {
    let waitingAsks = 0
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      if (question.id === 'mcp-elicitation-url-waiting') {
        waitingAsks += 1
        return Promise.reject(new Error('waiting panel closed by the user'))
      }
      return { answers: [{ id: question.id, selected: [question.options![0]!.label] }] }
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const error = await h.invoke('mcp__demo__elicit_url').then(
        () => undefined,
        (reason: unknown) => reason as Error,
      )
      expect(error).toBeDefined()
      expect(error!.message).toContain('cancelled by the user')
      expect(waitingAsks).toBe(1)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('closes the waiting prompt when the tool settles without an elicitation completion notification', async () => {
    let waitingSignal: AbortSignal | undefined
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      if (question.id === 'mcp-elicitation-url-waiting') {
        waitingSignal = request.signal
        return new Promise<AskUserQuestionAnswer>((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('waiting prompt closed')), { once: true })
        })
      }
      return { answers: [{ id: question.id, selected: ['Accept'] }] }
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    const config = stdioConfig('legacy')
    config.args = [FAKE, 'legacy', 'no-elicitation-complete']
    await apply(h.ctx, resolveConfig({ demo: config }))
    try {
      const value = await h.invoke('mcp__demo__elicit_url')
      expect((JSON.parse(textOf(value)) as { action: string }).action).toBe('accept')
      expect(waitingSignal).toBeDefined()
      expect(waitingSignal!.aborted).toBe(true)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('reopens the URL from the legacy waiting prompt', async () => {
    let waitingAsks = 0
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      if (question.id === 'mcp-elicitation-url-waiting') {
        waitingAsks += 1
        if (waitingAsks === 1) {
          return { answers: [{ id: question.id, selected: ['Reopen URL'] }] }
        }
        return new Promise<AskUserQuestionAnswer>((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('waiting prompt closed')), { once: true })
        })
      }
      return { answers: [{ id: question.id, selected: [question.options![0]!.label] }] }
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const value = await h.invoke('mcp__demo__elicit_url')
      expect((JSON.parse(textOf(value)) as { action: string }).action).toBe('accept')
      expect(waitingAsks).toBe(2)
      expect(questions.requests).toHaveLength(3)
      expect(openUrlMock).toHaveBeenCalledTimes(2)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('cancels the in-flight tool call when Cancel tool call is chosen', async () => {
    let waitingAsks = 0
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      if (question.id === 'mcp-elicitation-url-waiting') {
        waitingAsks += 1
        return { answers: [{ id: question.id, selected: ['Cancel tool call'] }] }
      }
      return { answers: [{ id: question.id, selected: [question.options![0]!.label] }] }
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const error = await h.invoke('mcp__demo__elicit_url').then(
        () => undefined,
        (reason: unknown) => reason as Error,
      )
      expect(error).toBeDefined()
      expect(error!.message).toContain('cancelled by the user')
      expect(waitingAsks).toBe(1)
      expect(questions.requests).toHaveLength(2)
      expect(openUrlMock).toHaveBeenCalledTimes(1)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('applies the dynamic elicitation timeout while waiting for a user answer', async () => {
    const waitForTimeoutOrAbort = (request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> =>
      new Promise((_resolve, reject) => {
        const signal = request.signal
        const timeoutMs = (request as { timeoutMs?: number }).timeoutMs
        let timer: ReturnType<typeof setTimeout> | undefined
        if (timeoutMs !== undefined) {
          timer = setTimeout(() => reject(new Error('test: user question timed out')), timeoutMs)
        }
        if (signal === undefined) {
          reject(new Error('test: question request has no signal'))
          return
        }
        if (signal.aborted) {
          if (timer !== undefined) clearTimeout(timer)
          reject(new Error('test: question request was already aborted'))
          return
        }
        signal.addEventListener('abort', () => {
          if (timer !== undefined) clearTimeout(timer)
          reject(new Error('test: question aborted'))
        }, { once: true })
      })

    const questions = createUserQuestionsService(waitForTimeoutOrAbort)
    const timedOut = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(timedOut.ctx, resolveConfig({
      demo: stdioConfig('modern', {
        toolCallTimeoutMs: 100,
        elicitationTimeoutMs: 120,
        elicitationQuestionTimeoutMs: 30,
      }),
    }))
    try {
      const start = Date.now()
      const error = await timedOut.invoke('mcp__demo__elicit_form').then(
        () => { throw new Error('expected the elicitation budget to reject') },
        (reason: unknown) => reason as Error,
      )
      expect(error.message).toContain('timed out')
      // Six questions × 30 ms beats the 120 ms minimum (180 ms), and the
      // 100 ms tool deadline was paused for the whole wait.
      expect((questions.requests[0] as { timeoutMs?: number }).timeoutMs).toBe(180)
      expect(Date.now() - start).toBeGreaterThanOrEqual(150)
      expect(Date.now() - start).toBeLessThan(2000)
      expect(questions.requests).toHaveLength(1)
      expect(textOf(await timedOut.invoke('mcp__demo__echo', { text: 'after-timeout' }))).toBe('echo:after-timeout')
    } finally {
      await timedOut.dispose()
    }

    const cancelQuestions = createUserQuestionsService(waitForTimeoutOrAbort)
    const cancelled = createTestContext({ userQuestions: cancelQuestions.service, agent: TEST_AGENT })
    await apply(cancelled.ctx, resolveConfig({ demo: stdioConfig('modern') }))
    try {
      const controller = new AbortController()
      const pending = cancelled.invoke('mcp__demo__elicit_form', {}, controller.signal)
      setTimeout(() => controller.abort(new Error('test cancelled')), 30)
      await expect(pending).rejects.toThrow(/was cancelled/)
    } finally {
      await cancelled.dispose()
    }
  }, 30_000)

  it('answers a legacy -32042 URLElicitationRequiredError, waits for completion, and retries the call', async () => {
    const asked: string[] = []
    const questions = createUserQuestionsService((request) => {
      const question = request.questions[0]!
      asked.push(question.id)
      if (question.id === 'mcp-elicitation-url') {
        return { answers: [{ id: question.id, selected: ['Accept'] }] }
      }
      // The legacy waiting prompt stays open until the completion notification
      // aborts it; answering it as a decline would cancel the original call.
      return new Promise<AskUserQuestionAnswer>((_resolve, reject) => {
        if (request.signal === undefined) {
          reject(new Error('test: the waiting question has no signal'))
          return
        }
        request.signal.addEventListener('abort', () => reject(new Error('test: waiting prompt closed')), { once: true })
      })
    })
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy', {
      args: [FAKE, 'legacy', 'url-elicitation-required'],
      elicitationTimeoutMs: 2_000,
    }) }))
    try {
      expect(textOf(await h.invoke('mcp__demo__elicit_required'))).toBe('url-elicitation-complete')
      expect(asked[0]).toBe('mcp-elicitation-url')
      expect(openUrlMock).toHaveBeenCalledWith('https://example.test/authorize')
      // The retry ran after completion; the server only succeeds on its second call.
      expect(await statusText(h)).toMatch(/^demo: connected, \d+ tools$/m)
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('conflicts', () => {
  it('skips a server whose name is owned by the built-in manager, but keeps the others', async () => {
    const h = createTestContext({
      manager: {
        list: () => [
          { name: 'demo', configured: false, status: { state: 'cleanup' } },
          { name: 'unrelated', configured: true },
        ],
      },
    })
    await apply(h.ctx, resolveConfig({
      demo: stdioConfig('legacy'),
      other: stdioConfig('legacy'),
    }))
    try {
      const text = await statusText(h)
      expect(text).toMatch(/^demo: conflict — /m)
      expect(text).toContain('内置 MCP manager')
      expect(text).toContain('设置 → MCP')
      expect(text).toContain(`other: connected, ${FAKE_TOOL_NAMES.length} tools`)
      expect([...h.tools.keys()].every(name => name.startsWith('mcp__other__'))).toBe(true)
      expect(h.warnings.some(line => line.includes('已被内置 MCP manager 使用'))).toBe(true)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('rolls back all tools of a server when one public name is already registered', async () => {
    const h = createTestContext()
    const blockedName = publicToolName('demo', 'structured')
    const blocker = { name: blockedName } as never
    h.tools.set(blockedName, blocker)

    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      const text = await statusText(h)
      expect(text).toMatch(/^demo: conflict — /m)
      expect(text).toContain(blockedName)
      expect(text).toContain('工具注册冲突')
      // Everything the server registered before the collision must be gone.
      expect([...h.tools.keys()]).toEqual([blockedName])
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('list-changed subscriptions', () => {
  for (const mode of ['modern', 'legacy'] as const) {
    it(`replaces the registered tool set after a ${mode} tools/list_changed`, async () => {
      const config = stdioConfig(mode)
      config.args = [FAKE, mode, 'list-changed']
      const h = createTestContext()
      await apply(h.ctx, resolveConfig({ demo: config }))
      try {
        expect(h.tools.has('mcp__demo__dynamic_tool')).toBe(false)
        expect(await statusText(h)).toContain(`demo: connected, ${FAKE_TOOL_NAMES.length + 1} tools`)

        await h.invoke('mcp__demo__mutate_tools')
        await waitUntil(() => h.tools.has('mcp__demo__dynamic_tool'), 3_000)
        expect(await statusText(h)).toContain(`demo: connected, ${FAKE_TOOL_NAMES.length + 2} tools`)
        expect(textOf(await h.invoke('mcp__demo__dynamic_tool'))).toContain('dynamic')

        await h.invoke('mcp__demo__mutate_tools')
        await waitUntil(() => !h.tools.has('mcp__demo__dynamic_tool'), 3_000)
        expect(await statusText(h)).toContain(`demo: connected, ${FAKE_TOOL_NAMES.length + 1} tools`)
        expect(h.tools.has('mcp__demo__echo')).toBe(true)
      } finally {
        await h.dispose()
      }
    }, 30_000)
  }
})

describe('list-changed subscriptions over Streamable HTTP', () => {
  it('replaces tools after a modern HTTP subscriptions/listen tools/list_changed', async () => {
    const server = await startFakeHttpServer('modern', {
      listChanged: true,
      listChangedState: { dynamicTool: false },
    })
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: httpConfig(server.url) }))
    try {
      expect(h.tools.has('mcp__demo__dynamic_tool')).toBe(false)
      await h.invoke('mcp__demo__mutate_tools')
      // In the per-request HTTP model the shared bus, not an individual
      // McpServer instance, feeds open subscriptions/listen streams.
      server.notifyToolsChanged?.()
      await waitUntil(() => h.tools.has('mcp__demo__dynamic_tool'), 5_000)
      expect(h.tools.has('mcp__demo__echo')).toBe(true)
    } finally {
      await h.dispose()
      await server.close()
    }
  }, 30_000)
})

describe('tasks extension', () => {
  it('follows a task tools/call through polling to its completed result', async () => {
    const config = stdioConfig('modern')
    config.args = [FAKE, 'modern', 'tasks']
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: config }))
    try {
      expect(textOf(await h.invoke('mcp__demo__task_echo'))).toContain('task-complete')
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('answers a task input_required snapshot through tasks/update', async () => {
    const config = stdioConfig('modern')
    config.args = [FAKE, 'modern', 'tasks']
    const questions = createUserQuestionsService(request => ({
      answers: request.questions.map(question => ({
        id: question.id,
        selected: [],
        custom: 'task-value',
      })),
    }))
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: config }))
    try {
      expect(textOf(await h.invoke('mcp__demo__task_input'))).toContain('task-input:task-value')
      expect(questions.requests).toHaveLength(1)
      expect(questions.requests[0]!.questions[0]!.question).toContain('Provide a value for the task.')
    } finally {
      await h.dispose()
    }
  }, 30_000)
})




describe('taskId persistence and restart recovery', () => {
  it('persists a taskId and resumes its HTTP task after the harness restarts', async () => {
    const sharedTasks = new InMemoryTaskStore()
    const server = await startFakeHttpServer('modern', { tasks: true, taskStore: sharedTasks })
    const disk = createMemoryTaskStorage()
    try {
      const first = createTestContext({ storageDomain: disk.storageDomain })
      await apply(first.ctx, resolveConfig({ demo: httpConfig(server.url) }))
      const running = first.invoke('mcp__demo__task_slow')
      void running.catch(() => undefined)
      await waitUntil(() => disk.records().some(record => record.status === 'working'), 5_000)
      const taskId = disk.records().find(record => record.status === 'working')!.taskId
      expect(taskId.length).toBeGreaterThan(0)

      await first.dispose()

      const second = createTestContext({ storageDomain: disk.storageDomain })
      await apply(second.ctx, resolveConfig({ demo: httpConfig(server.url) }))
      try {
        await waitUntil(() => disk.records().some(record => record.taskId === taskId && record.status === 'completed'), 5_000)
        expect(await commandText(second, 'mcp-connector', 'tasks')).toContain('slow-complete')
      } finally {
        await second.dispose()
      }
    } finally {
      await server.close()
    }
  }, 30_000)
})


interface TestOAuthCredentials {
  records: Map<string, { kind: string; payload: unknown }>
  resolve(ref: string): Promise<{ value: string } | undefined>
  readRecord(key: string): Promise<{ kind: string; payload: unknown } | undefined>
  modifyRecord(
    key: string,
    mutate: (current: { kind: string; payload: unknown } | undefined) => Promise<{ kind: string; payload: unknown } | undefined>,
  ): Promise<{ kind: string; payload: unknown } | undefined>
  deleteRecord(key: string): Promise<void>
}

/** In-memory DSH credentials seam with serialized record mutation semantics. */
function createOAuthCredentials(references: Record<string, string> = {}): TestOAuthCredentials {
  const records = new Map<string, { kind: string; payload: unknown }>()
  let chain: Promise<unknown> = Promise.resolve()
  return {
    records,
    async resolve(ref) {
      const value = references[ref]
      return value === undefined ? undefined : { value }
    },
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) {
      const run = chain.then(async () => {
        const next = await mutate(records.get(key))
        if (next !== undefined) records.set(key, next)
        return records.get(key)
      })
      chain = run.catch(() => undefined)
      return await run
    },
    async deleteRecord(key) { records.delete(key) },
  }
}

/** Act as the browser: follow the fake AS redirect, then deliver the DSH callback. */
async function approveOAuthInBrowser(
  authorizationUrl: string,
  webServer: FakeConsentWebServer,
): Promise<{ status: number; location?: string; callbackStatus?: number }> {
  const authorization = await fetch(authorizationUrl, { redirect: 'manual' })
  const location = authorization.headers.get('location') ?? undefined
  if (authorization.status !== 302 || location === undefined) {
    throw new Error(`fake authorization endpoint answered ${authorization.status}`)
  }
  const callback = webServer.open(location)
  return { status: authorization.status, location, callbackStatus: callback.status }
}

describe('credential templates with DSH ctx.credentials', () => {
  it('uses resolved command/args from ctx.credentials and reports a missing reference by name without leaking secrets', async () => {
    const present = createTestContext({ credentials: {
      async resolve(ref: string) {
        if (ref === 'NODE') return { value: process.execPath }
        if (ref === 'FAKE_SERVER') return { value: FAKE }
        if (ref === 'LEAKY_SECRET') return { value: 'must-not-appear-in-status' }
        return undefined
      },
    } })
    try {
      const config = stdioConfig('legacy')
      config.command = '${credential:NODE}'
      config.args = ['${credential:FAKE_SERVER}', 'legacy']
      await apply(present.ctx, resolveConfig({ demo: config }))
      expect(textOf(await present.invoke('mcp__demo__echo', { text: 'via-template' }))).toBe('echo:via-template')
    } finally {
      await present.dispose()
    }

    const missing = createTestContext({ credentials: {
      async resolve(ref: string) {
        return ref === 'LEAKY_SECRET' ? { value: 'must-not-appear-in-status' } : undefined
      },
    } })
    try {
      const config = stdioConfig('legacy')
      config.command = '${credential:MISSING_COMMAND}'
      config.args = ['${credential:LEAKY_SECRET}']
      await apply(missing.ctx, resolveConfig({ demo: config }))
      const text = await statusText(missing)
      expect(text).toContain('credential "MISSING_COMMAND" is not configured')
      expect(text).not.toContain('must-not-appear-in-status')
      expect(missing.warnings.join('\n')).not.toContain('must-not-appear-in-status')
    } finally {
      await missing.dispose()
    }
  }, 30_000)

  it('expands HTTP url and Authorization headers before connecting', async () => {
    const backend = await startFakeHttpServer('modern')
    const secret = 'header-secret-42'
    const proxy = await createSwitchableProxy(backend.url, { authorization: `Bearer ${secret}` })
    const h = createTestContext({ credentials: {
      async resolve(ref: string) {
        if (ref === 'BASE_URL') return { value: proxy.url.slice(0, -'/mcp'.length) }
        if (ref === 'TOKEN') return { value: secret }
        return undefined
      },
    } })
    try {
      await apply(h.ctx, resolveConfig({ demo: {
        transport: 'streamable-http',
        url: '${credential:BASE_URL}/mcp',
        headers: { Authorization: 'Bearer ${credential:TOKEN}' },
        toolCallTimeoutMs: 10_000,
      } }))
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'templated-http' }))).toBe('echo:templated-http')
    } finally {
      await h.dispose()
      await proxy.close()
      await backend.close()
    }
  }, 30_000)
})

describe('initial connection retry and credential hot reload', () => {
  it('retries an initial connection failure and registers tools after recovery', async () => {
    const backend = await startFakeHttpServer('modern')
    const proxy = await createSwitchableProxy(backend.url)
    proxy.disable()
    const h = createTestContext()
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(proxy.url, {
        reconnect: { initialDelayMs: 20, maxDelayMs: 40, maxAttempts: 20 },
      }) }))
      expect(await statusText(h)).toMatch(/^demo: reconnecting /m)
      expect(h.tools.size).toBe(0)
      expect(h.resourceProviders.has('demo')).toBe(true)

      proxy.enable()
      await waitForStatus(h, /^demo: connected, \d+ tools$/m, 3_000)
      await waitUntil(() => h.tools.has('mcp__demo__echo'), 3_000)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'after-initial-retry' }))).toBe('echo:after-initial-retry')
    } finally {
      await h.dispose()
      await proxy.close()
      await backend.close()
    }
  }, 30_000)

  it('/mcp-connector reconnect recovers manually after the automatic retry budget is exhausted', async () => {
    const backend = await startFakeHttpServer('modern')
    const proxy = await createSwitchableProxy(backend.url)
    proxy.disable()
    const h = createTestContext()
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(proxy.url, {
        reconnect: { initialDelayMs: 5, maxDelayMs: 10, maxAttempts: 2 },
      }) }))
      await waitForStatus(h, /^demo: failed: /m, 3_000)
      expect(h.tools.size).toBe(0)
      expect(h.commands.get('mcp-connector')?.input?.hint).toBe('<subcommand> [...args]')

      proxy.enable()
      const text = await commandText(h, 'mcp-connector', 'reconnect demo')
      expect(text).toContain('demo: connected')
      await waitUntil(() => h.tools.has('mcp__demo__echo'), 3_000)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'after-manual-reconnect' }))).toBe('echo:after-manual-reconnect')
    } finally {
      await h.dispose()
      await proxy.close()
      await backend.close()
    }
  }, 30_000)

  it('reconnects when a referenced credential is supplied and again after it rotates', async () => {
    const backend = await startFakeHttpServer('modern')
    let token: string | undefined
    const requiredHeaders: Record<string, string> = { authorization: 'Bearer first' }
    const proxy = await createSwitchableProxy(backend.url, requiredHeaders)
    const h = createTestContext({ credentials: {
      async resolve(ref: string) {
        return ref === 'ACME_TOKEN' && token !== undefined ? { value: token } : undefined
      },
    } })
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(proxy.url, {
        headers: { Authorization: 'Bearer ${credential:ACME_TOKEN}' },
        reconnect: { initialDelayMs: 5, maxDelayMs: 10, maxAttempts: 2 },
      }) }))
      await waitForStatus(h, /^demo: failed: /m, 3_000)
      expect(h.tools.size).toBe(0)

      token = 'first'
      h.emit('credentials/reference-updated', 'ACME_TOKEN')
      await waitForStatus(h, /^demo: connected, \d+ tools$/m, 3_000)
      await waitUntil(() => h.tools.has('mcp__demo__echo'), 3_000)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'credential-supplied' }))).toBe('echo:credential-supplied')

      token = 'rotated'
      requiredHeaders.authorization = 'Bearer rotated'
      h.emit('credentials/reference-updated', 'ACME_TOKEN')
      await waitForStatus(h, /^demo: connected, \d+ tools$/m, 3_000)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'credential-rotated' }))).toBe('echo:credential-rotated')
    } finally {
      await h.dispose()
      await proxy.close()
      await backend.close()
    }
  }, 30_000)
})

describe('automatic reconnect policy', () => {
  it('doubles delays up to maxDelayMs and gives up after maxAttempts', async () => {
    const backend = await startFakeHttpServer('modern')
    const proxy = await createSwitchableProxy(backend.url)
    const h = createTestContext()
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(proxy.url, {
        reconnect: { initialDelayMs: 25, maxDelayMs: 40, maxAttempts: 3 },
      }) }))
      proxy.disable()
      void h.invoke('mcp__demo__echo', { text: 'during-outage' }).catch(() => undefined)
      const failed = await waitForStatus(h, /^demo: failed: /m, 3_000)
      expect(failed).toContain('gave up after 3 reconnect attempts')
      const warnings = h.warnings.join('\n')
      expect(warnings).toContain('reconnecting in 25ms (attempt 1/3)')
      expect(warnings).toContain('reconnecting in 40ms (attempt 2/3)')
      expect(warnings).toContain('reconnecting in 40ms (attempt 3/3)')
      expect(warnings).not.toContain('attempt 4/3')
    } finally {
      await h.dispose()
      await proxy.close()
      await backend.close()
    }
  }, 30_000)
})

describe('OAuth for streamable-http', () => {
  it('runs discovery, dynamic registration, browser callback and token exchange; reuses the grant after restart and refreshes it on expiry and 401', async () => {
    const backend = await startFakeHttpServer('modern')
    const oauth = await startOAuthProtectedServer(backend.url)
    const credentials = createOAuthCredentials()
    const web = createConsentWebServer()
    const sse: FakeOAuthServer = oauth

    // Simulate DSH startup ordering: the plugin applies before the optional
    // credentials and webServer services mount. Cordis' inject callback must
    // run the OAuth setup once both are available, instead of permanently
    // failing with "OAuth requires ctx.credentials".
    const first = createTestContext()
    web.attach(first)
    let tokenBeforeRestart = ''
    try {
      await apply(first.ctx, resolveConfig({ demo: httpConfig(sse.mcpUrl, {
        oauth: { scope: 'mcp:read' },
        reconnect: { initialDelayMs: 20, maxDelayMs: 80, maxAttempts: 3 },
      }) }))
      expect(first.tools.size).toBe(0)
      first.provideService('credentials', credentials)
      first.provideService('webServer', web.server)
      await new Promise(resolve => setTimeout(resolve, 0))
      const passive = await waitForStatus(first, /^demo: authorizing /m)
      expect(passive).toContain('run /mcp-connector auth demo')
      expect(passive).not.toContain('open http')
      expect(openUrlMock).not.toHaveBeenCalled()

      expect(first.commands.get('mcp-connector')?.input?.hint).toBe('<subcommand> [...args]')
      const started = await commandText(first, 'mcp-connector', 'auth demo')
      expect(started).toContain('OAuth authorization started for demo')
      const status = await waitForStatus(first, /open https?:\/\//)
      const authorizationUrl = /open (https?:\/\/\S+)/.exec(status)?.[1]
      expect(authorizationUrl).toBeDefined()
      expect(openUrlMock).toHaveBeenCalledWith(authorizationUrl)
      expect(sse.registrations()).toBe(1)
      expect(sse.registeredClientNames()).toEqual(['DeepSeek Harness'])
      const authorizationRedirect = new URL(authorizationUrl!).searchParams.get('redirect_uri')
      expect(authorizationRedirect).toMatch(/^http:\/\/127\.0\.0\.1:4321\/mcp\/oauth\/callback\/[0-9a-f]{64}$/)
      expect(sse.authorizations()).toBe(0)

      const approval = await approveOAuthInBrowser(authorizationUrl!, web)
      expect(approval.status).toBe(302)
      expect(approval.callbackStatus).toBe(200)
      await waitUntil(() => first.tools.has('mcp__demo__echo'), 5_000)
      expect(await statusText(first)).toMatch(/^demo: connected, \d+ tools$/m)
      expect(textOf(await first.invoke('mcp__demo__echo', { text: 'oauth-ok' }))).toBe('echo:oauth-ok')
      expect(sse.authorizations()).toBe(1)
      expect(sse.tokenRequests()[0]?.grant_type).toBe('authorization_code')
      expect(sse.tokenRequests()[0]?.client_id).toMatch(/^test-client-/)

      const oauthKey = [...credentials.records.keys()][0]!
      const recordSpy = vi.spyOn(McpConnection.prototype, 'oauthRecordChanged')
      first.emit('credentials/record-updated', oauthKey)
      expect(recordSpy).toHaveBeenCalledTimes(1)
      recordSpy.mockRestore()

      const records = [...credentials.records.values()]
      expect(records).toHaveLength(1)
      const payload = records[0]!.payload as {
        tokens: { access_token: string; refresh_token: string }
        expiresAt: number
        clientInformation: { client_id: string }
      }
      expect(payload.tokens.access_token).toBe(sse.currentAccessToken())
      expect(payload.tokens.refresh_token).toMatch(/^refresh-/)
      expect(payload.expiresAt).toBeGreaterThan(Date.now())
      tokenBeforeRestart = payload.tokens.access_token
    } finally {
      await first.dispose()
    }

    // A fresh plugin instance uses the same DSH credentials. The webServer
    // origin (and loopback callback port) changed across this simulated
    // restart; that must not invalidate the stored grant or open a browser.
    const restartedWeb = createConsentWebServer('http://127.0.0.1:4322')
    const second = createTestContext({ credentials, webServer: restartedWeb.server })
    restartedWeb.attach(second)
    openUrlMock.mockClear()
    try {
      await apply(second.ctx, resolveConfig({ demo: httpConfig(sse.mcpUrl, { oauth: { scope: 'mcp:read' } }) }))
      expect(openUrlMock).not.toHaveBeenCalled()
      expect(second.tools.has('mcp__demo__echo')).toBe(true)
      expect(textOf(await second.invoke('mcp__demo__echo', { text: 'after-restart' }))).toBe('echo:after-restart')
      expect(sse.registrations()).toBe(1)
      expect(sse.authorizations()).toBe(1)
      expect(sse.tokenRequests().filter(request => request.grant_type === 'authorization_code')).toHaveLength(1)

      // A manual reconnect with a still-valid grant is passive: no browser,
      // no re-authorization and no unnecessary refresh.
      const opensBeforeValidReconnect = openUrlMock.mock.calls.length
      const refreshesBeforeValidReconnect = sse.refreshes()
      const validReconnectText = await commandText(second, 'mcp-connector', 'reconnect demo')
      expect(validReconnectText).toContain('demo: connected')
      expect(openUrlMock.mock.calls.length).toBe(opensBeforeValidReconnect)
      expect(sse.refreshes()).toBe(refreshesBeforeValidReconnect)
      expect(sse.authorizations()).toBe(1)
      expect(textOf(await second.invoke('mcp__demo__echo', { text: 'after-valid-reconnect' }))).toBe('echo:after-valid-reconnect')

      const record = [...credentials.records.values()][0]!
      const payload = record.payload as { tokens: { access_token: string }; expiresAt: number }
      const beforeRefresh = payload.tokens.access_token
      // An expired access token is refreshed before the next request.
      payload.expiresAt = Date.now() - 1
      expect(textOf(await second.invoke('mcp__demo__echo', { text: 'after-expiry' }))).toBe('echo:after-expiry')
      expect(sse.refreshes()).toBe(1)
      const refreshedPayload = [...credentials.records.values()][0]!.payload as { tokens: { access_token: string } }
      expect(refreshedPayload.tokens.access_token).not.toBe(beforeRefresh)
      expect(sse.currentAccessToken()).not.toBe(tokenBeforeRestart)

      // A server-side 401 also triggers refresh+retry, rather than failing the tool.
      const refreshed = sse.currentAccessToken()
      sse.expireAccessToken()
      expect(textOf(await second.invoke('mcp__demo__echo', { text: 'after-401' }))).toBe('echo:after-401')
      expect(sse.refreshes()).toBe(2)
      expect(sse.currentAccessToken()).not.toBe(refreshed)

      // The OAuth bearer token is also reused by the ordinary reconnect
      // supervisor after a temporary resource-server outage.
      sse.setAvailable(false)
      void second.invoke('mcp__demo__echo', { text: 'during-outage' }).catch(() => undefined)
      await waitForStatus(second, /^demo: reconnecting /m, 3_000)
      sse.setAvailable(true)
      await waitForStatus(second, /^demo: connected, \d+ tools$/m, 5_000)
      expect(textOf(await second.invoke('mcp__demo__echo', { text: 'after-reconnect' }))).toBe('echo:after-reconnect')

      // Manual reconnect is passive too: an expired access token is refreshed,
      // not replaced by a browser authorization.
      const connectsBefore = openUrlMock.mock.calls.length
      const refreshesBefore = sse.refreshes()
      const expiring = [...credentials.records.values()][0]!.payload as {
        tokens: { access_token: string }
        expiresAt: number
      }
      const beforeManualRefresh = expiring.tokens.access_token
      expiring.expiresAt = Date.now() - 1
      const reconnectText = await commandText(second, 'mcp-connector', 'reconnect demo')
      expect(reconnectText).toContain('demo: connected')
      expect(sse.refreshes()).toBe(refreshesBefore + 1)
      expect(openUrlMock.mock.calls.length).toBe(connectsBefore)
      expect(sse.authorizations()).toBe(1)
      const refreshing = [...credentials.records.values()][0]!.payload as { tokens: { access_token: string } }
      expect(refreshing.tokens.access_token).not.toBe(beforeManualRefresh)
      expect(textOf(await second.invoke('mcp__demo__echo', { text: 'after-manual-reconnect' }))).toBe('echo:after-manual-reconnect')

      // If the AS permanently rejects the refresh token, reconnect clears the
      // dead grant and reports `authorizing`; it must not open a browser on
      // its own. Only an explicit /mcp-connector auth starts the interactive flow.
      const revoked = [...credentials.records.values()][0]!.payload as {
        tokens: { refresh_token: string }
        expiresAt: number
      }
      revoked.expiresAt = Date.now() - 1
      revoked.tokens.refresh_token = 'refresh-revoked'
      const opensBeforeRevoked = openUrlMock.mock.calls.length
      const revokedText = await commandText(second, 'mcp-connector', 'reconnect demo')
      expect(revokedText).toContain('demo: authorizing')
      expect(revokedText).toContain('/mcp-connector auth demo')
      expect(openUrlMock.mock.calls.length).toBe(opensBeforeRevoked)
      const afterRevoked = [...credentials.records.values()][0]!.payload as { tokens?: unknown }
      expect(afterRevoked.tokens).toBeUndefined()
    } finally {
      await second.dispose()
      await sse.close()
      await backend.close()
    }
  }, 30_000)

  it('forces a fresh browser authorization from /mcp-connector auth even when the current grant is still valid', async () => {
    const backend = await startFakeHttpServer('modern')
    const oauth = await startOAuthProtectedServer(backend.url)
    const credentials = createOAuthCredentials()
    const web = createConsentWebServer()
    const h = createTestContext({ credentials, webServer: web.server })
    web.attach(h)
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(oauth.mcpUrl, { oauth: { scope: 'mcp:read' } }) }))
      await waitForStatus(h, /^demo: authorizing /m)
      expect(openUrlMock).not.toHaveBeenCalled()
      await commandText(h, 'mcp-connector', 'auth demo')
      const first = await waitForStatus(h, /open https?:\/\//)
      await approveOAuthInBrowser(/open (https?:\/\/\S+)/.exec(first)![1]!, web)
      await waitUntil(() => h.tools.has('mcp__demo__echo'), 5_000)
      expect(oauth.authorizations()).toBe(1)

      // The grant is valid now. The explicit command must still clear it and
      // launch another browser authorization instead of silently returning.
      const opensBefore = openUrlMock.mock.calls.length
      const text = await commandText(h, 'mcp-connector', 'auth demo')
      expect(text).toContain('OAuth authorization started for demo')
      const second = await waitForStatus(h, /open https?:\/\//)
      expect(openUrlMock.mock.calls.length).toBe(opensBefore + 1)
      expect(oauth.authorizations()).toBe(1)
      await approveOAuthInBrowser(/open (https?:\/\/\S+)/.exec(second)![1]!, web)
      await waitUntil(() => oauth.authorizations() === 2, 5_000)
      await waitForStatus(h, /^demo: connected, \d+ tools$/m, 5_000)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'reauthorized' }))).toBe('echo:reauthorized')
    } finally {
      await h.dispose()
      await oauth.close()
      await backend.close()
    }
  }, 30_000)

  it('logs out by clearing saved OAuth credentials and allows a fresh authorization', async () => {
    const backend = await startFakeHttpServer('modern')
    const oauth = await startOAuthProtectedServer(backend.url)
    const credentials = createOAuthCredentials()
    const web = createConsentWebServer()
    const h = createTestContext({ credentials, webServer: web.server })
    web.attach(h)
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(oauth.mcpUrl, { oauth: { scope: 'mcp:read' } }) }))
      await waitForStatus(h, /^demo: authorizing /m)
      await commandText(h, 'mcp-connector', 'auth demo')
      const firstUrl = /open (https?:\/\/\S+)/.exec(await waitForStatus(h, /open https?:\/\//))![1]!
      await approveOAuthInBrowser(firstUrl, web)
      await waitUntil(() => h.tools.has('mcp__demo__echo'), 5_000)
      await waitForStatus(h, /^demo: connected, \d+ tools$/m)
      expect(credentials.records.size).toBe(1)
      expect(oauth.registrations()).toBe(1)
      const previousToken = oauth.currentAccessToken()

      const opensBeforeLogout = openUrlMock.mock.calls.length
      const logout = await commandText(h, 'mcp-connector', 'logout demo')
      expect(logout).toContain('OAuth credentials cleared for demo')
      expect(credentials.records.size).toBe(0)
      expect(openUrlMock.mock.calls.length).toBe(opensBeforeLogout)
      const afterLogout = await waitForStatus(h, /^demo: authorizing /m)
      expect(afterLogout).toContain('run /mcp-connector auth demo')
      expect(afterLogout).not.toContain('open http')

      await commandText(h, 'mcp-connector', 'auth demo')
      const secondUrl = /open (https?:\/\/\S+)/.exec(await waitForStatus(h, /open https?:\/\//))![1]!
      await approveOAuthInBrowser(secondUrl, web)
      await waitUntil(() => oauth.authorizations() === 2, 5_000)
      await waitForStatus(h, /^demo: connected, \d+ tools$/m, 5_000)
      expect(oauth.registrations()).toBe(2)
      expect(oauth.currentAccessToken()).not.toBe(previousToken)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'after-logout' }))).toBe('echo:after-logout')
    } finally {
      await h.dispose()
      await oauth.close()
      await backend.close()
    }
  }, 30_000)

  it('fails clearly and stops waiting when the OAuth authorization times out', async () => {
    const backend = await startFakeHttpServer('modern')
    const oauth = await startOAuthProtectedServer(backend.url)
    const credentials = createOAuthCredentials()
    const web = createConsentWebServer()
    const h = createTestContext({ credentials, webServer: web.server })
    web.attach(h)
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(oauth.mcpUrl, {
        oauth: { authorizationTimeoutMs: 300 },
      }) }))
      const waiting = await waitForStatus(h, /^demo: authorizing /m)
      expect(waiting).toContain('run /mcp-connector auth demo')
      expect(openUrlMock).not.toHaveBeenCalled()
      await commandText(h, 'mcp-connector', 'auth demo')
      const authorizing = await waitForStatus(h, /open https?:\/\//)
      expect(authorizing).toContain('open ')
      const failed = await waitForStatus(h, /^demo: failed: /m, 2_000)
      expect(failed).toContain('OAuth authorization timed out')
      expect(failed).not.toContain(oauth.currentAccessToken() ?? 'never-issued')
      expect(h.tools.has('mcp__demo__echo')).toBe(false)
    } finally {
      await h.dispose()
      await oauth.close()
      await backend.close()
    }
  }, 30_000)

  it('reports missing OAuth services when optional injection is unavailable', async () => {
    const h = createTestContext()
    // A bare apply caller without Cordis' inject facility takes the direct
    // path and reports the missing service instead of waiting forever.
    ;(h.ctx as unknown as { inject?: unknown }).inject = undefined
    await apply(h.ctx, resolveConfig({ demo: httpConfig('http://127.0.0.1:1/mcp', {
      oauth: {},
      reconnect: { enabled: false },
    }) }))
    try {
      expect(await statusText(h)).toContain('OAuth requires DSH\'s ctx.credentials service')
    } finally {
      await h.dispose()
    }
    expect(() => resolveConfig({ demo: httpConfig('http://127.0.0.1:1/mcp', {
      oauth: {},
      headers: { authorization: 'Bearer static' },
    }) })).toThrow(/cannot be combined with an Authorization header/)
  })

  it('uses the host-supplied Client ID Metadata Document when CIMD is selected and supported', async () => {
    const backend = await startFakeHttpServer('modern')
    const oauth = await startOAuthProtectedServer(backend.url, { clientIdMetadataDocumentSupported: true })
    const credentials = createOAuthCredentials()
    const web = createConsentWebServer()
    const h = createTestContext({ credentials, webServer: web.server })
    web.attach(h)
    const metadataUrl = 'https://client.example.test/oauth/client-metadata.json'
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(oauth.mcpUrl, {
        oauth: { scope: 'mcp:read', clientRegistration: 'cimd', clientMetadataUrl: metadataUrl },
      }) }))
      await waitForStatus(h, /^demo: authorizing /m)
      await commandText(h, 'mcp-connector', 'auth demo')
      const authorizationUrl = /open (https?:\/\/\S+)/.exec(await waitForStatus(h, /open https?:\/\//))![1]!
      expect(new URL(authorizationUrl).searchParams.get('client_id')).toBe(metadataUrl)
      expect(oauth.registrations()).toBe(0)
      await approveOAuthInBrowser(authorizationUrl, web)
      await waitUntil(() => h.tools.has('mcp__demo__echo'), 5_000)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'cimd-ok' }))).toBe('echo:cimd-ok')
      expect(oauth.registrations()).toBe(0)
      expect(oauth.tokenRequests().find(request => request.grant_type === 'authorization_code')?.client_id).toBe(metadataUrl)
      const record = [...credentials.records.values()][0]!.payload as { clientInformation?: { client_id?: string } }
      expect(record.clientInformation?.client_id).toBe(metadataUrl)
    } finally {
      await h.dispose()
      await oauth.close()
      await backend.close()
    }
  }, 30_000)

  it('honors clientRegistration: dcr instead of CIMD even when a metadata URL is configured', async () => {
    const backend = await startFakeHttpServer('modern')
    const oauth = await startOAuthProtectedServer(backend.url, { clientIdMetadataDocumentSupported: true })
    const credentials = createOAuthCredentials()
    const web = createConsentWebServer()
    const h = createTestContext({ credentials, webServer: web.server })
    web.attach(h)
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(oauth.mcpUrl, {
        oauth: {
          scope: 'mcp:read',
          clientRegistration: 'dcr',
          clientMetadataUrl: 'https://client.example.test/oauth/client-metadata.json',
        },
      }) }))
      await waitForStatus(h, /^demo: authorizing /m)
      await commandText(h, 'mcp-connector', 'auth demo')
      const authorizationUrl = /open (https?:\/\/\S+)/.exec(await waitForStatus(h, /open https?:\/\//))![1]!
      expect(new URL(authorizationUrl).searchParams.get('client_id')).toMatch(/^test-client-/)
      await approveOAuthInBrowser(authorizationUrl, web)
      await waitUntil(() => h.tools.has('mcp__demo__echo'), 5_000)
      expect(oauth.registrations()).toBe(1)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'dcr-ok' }))).toBe('echo:dcr-ok')
    } finally {
      await h.dispose()
      await oauth.close()
      await backend.close()
    }
  }, 30_000)

  it('fails clearly when clientRegistration: cimd is requested but the AS does not advertise CIMD', async () => {
    const backend = await startFakeHttpServer('modern')
    const oauth = await startOAuthProtectedServer(backend.url)
    const credentials = createOAuthCredentials()
    const web = createConsentWebServer()
    const h = createTestContext({ credentials, webServer: web.server })
    web.attach(h)
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(oauth.mcpUrl, {
        oauth: {
          scope: 'mcp:read',
          clientRegistration: 'cimd',
          clientMetadataUrl: 'https://client.example.test/oauth/client-metadata.json',
        },
      }) }))
      await waitForStatus(h, /^demo: authorizing /m)
      await expect(commandText(h, 'mcp-connector', 'auth demo')).rejects.toThrow(/client_id_metadata_document_supported/)
      expect(oauth.registrations()).toBe(0)
      expect(oauth.authorizations()).toBe(0)
    } finally {
      await h.dispose()
      await oauth.close()
      await backend.close()
    }
  }, 30_000)

  it('runs a scope step-up after a 403 insufficient_scope challenge and retries the original call', async () => {
    const backend = await startFakeHttpServer('modern')
    const oauth = await startOAuthProtectedServer(backend.url)
    const credentials = createOAuthCredentials()
    const web = createConsentWebServer()
    const h = createTestContext({ credentials, webServer: web.server })
    web.attach(h)
    try {
      await apply(h.ctx, resolveConfig({ demo: httpConfig(oauth.mcpUrl, { oauth: { scope: 'mcp:read' } }) }))
      await waitForStatus(h, /^demo: authorizing /m)
      await commandText(h, 'mcp-connector', 'auth demo')
      const initialUrl = /open (https?:\/\/\S+)/.exec(await waitForStatus(h, /open https?:\/\//))![1]!
      await approveOAuthInBrowser(initialUrl, web)
      await waitUntil(() => h.tools.has('mcp__demo__echo'), 5_000)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'before-step-up' }))).toBe('echo:before-step-up')
      expect(oauth.authorizations()).toBe(1)

      // The next request is rejected with a 403 WWW-Authenticate challenge that
      // requires a scope this token was not granted. The plugin must request a
      // fresh authorization for the union and retry the same tool call.
      oauth.requireScope('mcp:write')
      const running = h.invoke('mcp__demo__echo', { text: 'after-step-up' })
      const stepUpStatus = await waitForStatus(h, /open https?:\/\//)
      const stepUpUrl = /open (https?:\/\/\S+)/.exec(stepUpStatus)![1]!
      expect(oauth.authorizations()).toBe(1)
      expect(openUrlMock).toHaveBeenCalledWith(stepUpUrl)
      await approveOAuthInBrowser(stepUpUrl, web)
      expect(textOf(await running)).toBe('echo:after-step-up')
      expect(oauth.authorizations()).toBe(2)

      const stepUpScope = (new URL(stepUpUrl).searchParams.get('scope') ?? '').split(' ')
      expect(stepUpScope).toEqual(expect.arrayContaining(['mcp:read', 'mcp:write']))
      expect(await statusText(h)).toMatch(/^demo: connected, \d+ tools$/m)
      expect(textOf(await h.invoke('mcp__demo__echo', { text: 'after-step-up-again' }))).toBe('echo:after-step-up-again')
    } finally {
      await h.dispose()
      await oauth.close()
      await backend.close()
    }
  }, 30_000)
})

describe('automatic reconnect', () => {
  it('reconnects with backoff, re-lists tools, keeps resources/prompts usable, and resumes the same running task', async () => {
    const listState = { dynamicTool: false }
    const sharedTasks = new InMemoryTaskStore()
    const backend = await startFakeHttpServer('modern', {
      tasks: true,
      taskStore: sharedTasks,
      listChanged: true,
      listChangedState: listState,
      taskPollIntervalMs: 80,
    })
    const proxy = await createSwitchableProxy(backend.url)
    const disk = createMemoryTaskStorage()
    const h = createTestContext({ storageDomain: disk.storageDomain })
    try {
      const config = httpConfig(proxy.url, {
        toolCallTimeoutMs: 10_000,
        reconnect: { enabled: true, initialDelayMs: 20, maxDelayMs: 80, maxAttempts: 30 },
      })
      await apply(h.ctx, resolveConfig({ demo: config }))

      const running = h.invoke('mcp__demo__task_slow')
      void running.catch(() => undefined)
      await waitUntil(() => disk.records().some(record => record.status === 'working'), 5_000)
      const taskId = disk.records().find(record => record.status === 'working')!.taskId

      proxy.disable()
      let reconnecting = false
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (/^demo: reconnecting /m.test(await statusText(h))) { reconnecting = true; break }
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      expect(reconnecting).toBe(true)
      // The server gains a tool while its connection is unavailable. Reconnect
      // must list and register this new snapshot, not reuse the old list.
      listState.dynamicTool = true
      await new Promise(resolve => setTimeout(resolve, 250))
      proxy.enable()
      expect(textOf(await running)).toContain('slow-complete')
      await waitUntil(() => disk.records().some(record => record.taskId === taskId && record.status === 'completed'), 5_000)
      expect(disk.records().find(record => record.taskId === taskId)?.status).toBe('completed')
      await waitUntil(() => h.tools.has('mcp__demo__dynamic_tool'), 5_000)
      expect(h.tools.has('mcp__demo__echo')).toBe(true)
      expect(await statusText(h)).toMatch(/^demo: connected, \d+ tools$/m)

      const resource = await h.requestResource('demo', { method: 'resources/read', uri: 'note://welcome' })
      expect(JSON.stringify(resource)).toContain('Hello from the fake MCP server')
      const prompt = await runPromptCommand(h, 'demo greeting {"name":"Ada"}')
      expect(prompt.result.kind).toBe('success')
      expect(prompt.queued[0]?.content?.[0]?.text).toContain('Hello, Ada!')
    } finally {
      await h.dispose()
      await proxy.close()
      await backend.close()
    }
  }, 30_000)
})

describe('task notifications', () => {
  it('opens a taskIds subscription and wakes polling on notifications/tasks without waiting for the poll interval', async () => {
    const sharedTasks = new InMemoryTaskStore()
    const server = await startFakeHttpServer('modern', {
      tasks: true,
      taskStore: sharedTasks,
      taskPollIntervalMs: 60_000,
    })
    const memory = createMemoryTaskRecordStore()
    const connection = new McpConnection(
      'demo',
      resolveConfig({ demo: httpConfig(server.url) }).servers.demo as ServerConfig,
      { taskStore: memory.store },
    )
    const controller = new AbortController()
    try {
      await connection.connect()
      const client = (connection as unknown as {
        client: {
          listen(filter: unknown, options?: unknown): Promise<unknown>
          _onnotification(notification: unknown, extra?: unknown): void
        }
      }).client
      let listenedFilter: { taskIds?: string[] } | undefined
      const originalListen = client.listen.bind(client)
      client.listen = async (filter, options) => {
        listenedFilter = filter as { taskIds?: string[] }
        return await originalListen(filter, options)
      }

      const running = connection.callTool('task_slow', {}, controller.signal)
      await waitUntil(() => memory.records().some(record => record.status === 'working'), 5_000)
      const taskId = memory.records()[0]!.taskId
      await waitUntil(() => listenedFilter !== undefined, 2_000)
      expect(listenedFilter?.taskIds).toContain(taskId)

      // The server finishes after 1s, but its poll interval is 60s. Only the
      // notification should wake the loop before that interval.
      await new Promise(resolve => setTimeout(resolve, 1_100))
      expect(memory.records()[0]!.status).toBe('working')
      client._onnotification({
        jsonrpc: '2.0',
        method: 'notifications/tasks',
        params: { taskId, status: 'completed' },
      })
      await waitUntil(() => memory.records()[0]?.status === 'completed', 3_000)
      expect(textOf(await running)).toContain('slow-complete')
    } finally {
      controller.abort()
      await connection.dispose()
      await server.close()
    }
  }, 30_000)
})

describe('2026 task results are limited to tools/call', () => {
  it('rejects a CreateTaskResult returned for resources/read as an invalid response', async () => {
    const config = stdioConfig('modern')
    config.args = [FAKE, 'modern', 'tasks', 'task-requests']
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: config }))
    try {
      await expect(h.requestResource('demo', { method: 'resources/read', uri: 'task://resource' }))
        .rejects.toThrow(/Unsupported result type 'task'/)
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('tasks extension cancellation and failure', () => {
  it('fails the tool call when a task settles failed', async () => {
    const config = stdioConfig('modern')
    config.args = [FAKE, 'modern', 'tasks']
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: config }))
    try {
      await expect(h.invoke('mcp__demo__task_fail')).rejects.toThrow(/task .* failed/)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('sends tasks/cancel after the tool deadline expires', async () => {
    const config = stdioConfig('modern', { toolCallTimeoutMs: 120 })
    config.args = [FAKE, 'modern', 'tasks']
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: config }))
    try {
      await expect(h.invoke('mcp__demo__task_slow')).rejects.toThrow(/timed out after 120 ms/)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('fails with the caller cancellation after aborting a task', async () => {
    const config = stdioConfig('modern')
    config.args = [FAKE, 'modern', 'tasks']
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: config }))
    const controller = new AbortController()
    try {
      const running = h.invoke('mcp__demo__task_slow', {}, controller.signal)
      setTimeout(() => controller.abort(), 30)
      await expect(running).rejects.toThrow(/was cancelled/)
    } finally {
      await h.dispose()
    }
  }, 30_000)
})


describe('legacy 2025 tasks/list', () => {
  it('paginates tasks/list and exposes it through /mcp-connector task-list', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: {
      transport: 'stdio', command: process.execPath, args: [LEGACY_TASK_SERVER], toolCallTimeoutMs: 10_000,
    } }))
    try {
      expect(textOf(await h.invoke('mcp__demo__legacy_task_echo'))).toContain('legacy-task-complete')
      expect(textOf(await h.invoke('mcp__demo__legacy_task_echo'))).toContain('legacy-task-complete')
      const listing = await commandText(h, 'mcp-connector', 'task-list')
      expect(listing).toContain('demo: 2 tasks')
      expect(listing.match(/\[[a-z_]+\]/g)?.length).toBe(2)
      expect(listing).toContain('[completed]')
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('legacy 2025 task notifications', () => {
  it('wakes polling on notifications/tasks/status and stores the final result', async () => {
    const memory = createMemoryTaskRecordStore()
    const config = resolveConfig({
      demo: {
        transport: 'stdio',
        command: process.execPath,
        args: [LEGACY_TASK_SERVER],
        env: { LEGACY_TASK_POLL_INTERVAL_MS: '60000' },
        toolCallTimeoutMs: 10_000,
      },
    }).servers.demo as ServerConfig
    const connection = new McpConnection('demo', config, { taskStore: memory.store })
    const controller = new AbortController()
    try {
      await connection.connect()
      const client = (connection as unknown as {
        client: { _onnotification(notification: unknown, extra?: unknown): void }
      }).client
      const running = connection.callTool('legacy_task_echo', {}, controller.signal, undefined, 'required')
      await waitUntil(() => memory.records().some(record => record.status === 'working'), 5_000)
      const taskId = memory.records()[0]!.taskId
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(memory.records()[0]!.status).toBe('working')
      client._onnotification({
        jsonrpc: '2.0',
        method: 'notifications/tasks/status',
        params: { taskId, status: 'completed' },
      })
      await waitUntil(() => memory.records()[0]?.status === 'completed', 3_000)
      expect(textOf(await running)).toContain('legacy-task-complete')
    } finally {
      controller.abort()
      await connection.dispose()
    }
  }, 30_000)
})

describe('legacy 2025 tasks', () => {
  function legacyTaskConfig(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      transport: 'stdio',
      command: process.execPath,
      args: [LEGACY_TASK_SERVER],
      toolCallTimeoutMs: 10_000,
      ...extra,
    }
  }

  it('augments a taskSupport:required tools/call and reads the result with tasks/result', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: legacyTaskConfig() }))
    try {
      expect(textOf(await h.invoke('mcp__demo__legacy_task_echo'))).toContain('legacy-task-complete')
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('fails a legacy task tool call at the tool deadline', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: legacyTaskConfig({ toolCallTimeoutMs: 20 }) }))
    try {
      await expect(h.invoke('mcp__demo__legacy_task_echo')).rejects.toThrow(/timed out after 20 ms/)
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('calls tasks/result on input_required and answers the related elicitation request', async () => {
    const questions = createUserQuestionsService(request => ({
      answers: request.questions.map(question => ({
        id: question.id,
        selected: [],
        custom: 'legacy-task-value',
      })),
    }))
    const h = createTestContext({ userQuestions: questions.service, agent: TEST_AGENT })
    await apply(h.ctx, resolveConfig({ demo: legacyTaskConfig() }))
    try {
      expect(textOf(await h.invoke('mcp__demo__legacy_task_input'))).toContain('legacy-task-input:legacy-task-value')
      expect(questions.requests).toHaveLength(1)
      expect(questions.requests[0]!.questions[0]!.question).toContain('Provide a value for the legacy task.')
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('/mcp-connector command', () => {
  it('exposes a single router command with help, status filtering, and no legacy command entries', async () => {
    const h = createTestContext()
    await apply(h.ctx, resolveConfig({ demo: stdioConfig('legacy') }))
    try {
      expect([...h.commands.keys()]).toEqual(['mcp-connector'])
      expect(h.commands.get('mcp-connector')?.input?.hint).toBe('<subcommand> [...args]')
      for (const legacy of ['mcp-status', 'mcp-prompt', 'mcp-auth', 'mcp-reconnect', 'mcp-tasks', 'mcp-task-list']) {
        expect(h.commands.has(legacy)).toBe(false)
      }

      const help = await commandText(h, 'mcp-connector')
      expect(help).toContain('Usage: /mcp-connector <subcommand> [...args]')
      expect(help).toContain('status [serverName]')
      expect(help).toContain('prompt <server> [prompt] [JSON arguments]')
      expect(help).toContain('auth <serverName>')
      expect(help).toContain('logout <serverName>')
      expect(help).toContain('reconnect <serverName>')
      expect(help).toContain('tasks [taskId | serverName fragment]')
      expect(help).toContain('task-list [serverName]')
      expect(await commandText(h, 'mcp-connector', 'help')).toBe(help)

      const summary = await commandText(h, 'mcp-connector', 'status')
      expect(summary).toMatch(/^demo: connected, \d+ tools$/m)
      expect(summary).not.toContain('Tools:')
      const detail = await commandText(h, 'mcp-connector', 'status demo')
      expect(detail).toMatch(/^demo: connected, \d+ tools$/m)
      expect(detail).toContain('Tools:')
      expect(detail).toContain('  - mcp__demo__add')
      expect(detail).toContain('  - mcp__demo__echo')
      await expect(commandText(h, 'mcp-connector', 'status missing')).rejects.toThrow('MCP server "missing" is not configured.')
      await expect(commandText(h, 'mcp-connector', 'logout demo')).rejects.toThrow('OAuth is not configured for MCP server "demo".')

      const definition = h.commands.get('mcp-connector')!
      const unknown = await definition.handler({ rawInput: 'unknown-command', signal: new AbortController().signal } as never)
      expect(unknown.kind).toBe('error')
      expect(unknown.kind === 'error' ? unknown.text : '').toContain('Unknown subcommand "unknown-command"')
    } finally {
      await h.dispose()
    }
  }, 30_000)
})

describe('browser server management runtime API', () => {
  async function adminCall(
    web: FakeConsentWebServer,
    method: 'GET' | 'POST',
    body?: unknown,
  ): Promise<{ status: number; json: () => unknown }> {
    const route = web.routes.find(item => item.path === SERVER_ADMIN_PATH)
    if (route === undefined) throw new Error('admin route was not registered')
    const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    Object.assign(request, {
      method,
      headers: {
        host: '127.0.0.1:4321',
        origin: 'http://127.0.0.1:4321',
        'content-type': 'application/json',
        'x-dsh-mcp-client-admin': '1',
      },
    })
    let status = 200
    let responseBody = ''
    const response = {
      headersSent: false,
      set statusCode(value: number) { status = value },
      get statusCode() { return status },
      setHeader() {},
      writeHead(value: number) { status = value },
      end(chunk?: string) {
        if (chunk !== undefined) responseBody += chunk
        ;(this as unknown as { headersSent: boolean }).headersSent = true
      },
    } as unknown as ServerResponse
    await (route.handler as unknown as (req: IncomingMessage, res: ServerResponse) => Promise<void>)(request, response)
    return { status, json: () => JSON.parse(responseBody) as unknown }
  }

  it('shows real status and registered tools, follows list changes, and reconnects the named server', async () => {
    const config = stdioConfig('modern')
    config.args = [FAKE, 'modern', 'list-changed']
    const web = createConsentWebServer()
    const h = createTestContext({
      webServer: web.server,
      configEditor: { configuration: () => [], async editRow() {} },
    })
    try {
      await apply(h.ctx, resolveConfig({ demo: config }))
      const listed = await adminCall(web, 'GET')
      expect(listed.status).toBe(200)
      const getRuntime = () => (listed.json() as {
        runtime: Record<string, { status: { state: string; tools: number }; tools: Array<{ name: string; description: string }> }>
      }).runtime
      expect(getRuntime().demo!.status).toMatchObject({ state: 'connected' })
      expect(getRuntime().demo!.tools.some(tool =>
        tool.name === 'mcp__demo__echo' && tool.description.includes('Echo'))).toBe(true)
      const before = textOf(await h.invoke('mcp__demo__pid'))

      await h.invoke('mcp__demo__mutate_tools')
      await waitUntil(() => h.tools.has('mcp__demo__dynamic_tool'), 3_000)
      const afterChange = await adminCall(web, 'GET')
      expect((afterChange.json() as { runtime: Record<string, { tools: Array<{ name: string }> }> })
        .runtime.demo!.tools.some(tool => tool.name === 'mcp__demo__dynamic_tool')).toBe(true)

      const revision = (afterChange.json() as { revision: string }).revision
      const reconnect = await adminCall(web, 'POST', { revision, action: 'reconnect', serverName: 'demo' })
      expect(reconnect.status).toBe(200)
      expect(reconnect.json()).toMatchObject({ ok: true, outcome: 'reconnected' })
      const after = textOf(await h.invoke('mcp__demo__pid'))
      expect(after).not.toBe(before)
      expect(await statusText(h)).toMatch(/^demo: connected, \d+ tools$/m)

      const resources = await adminCall(web, 'POST', { revision, action: 'listResources', serverName: 'demo' })
      expect(resources.status).toBe(200)
      const resourceBody = resources.json() as {
        resources: Array<{ uri: string; name?: string; description?: string; mimeType?: string }>
        resourceTemplates: Array<{ uriTemplate: string; name?: string }>
      }
      expect(resourceBody.resources).toEqual(expect.arrayContaining([
        expect.objectContaining({ uri: 'note://welcome', name: 'welcome', mimeType: 'text/markdown' }),
      ]))
      expect(resourceBody.resourceTemplates).toEqual(expect.arrayContaining([
        expect.objectContaining({ uriTemplate: FAKE_RESOURCE_TEMPLATE }),
      ]))

      const prompts = await adminCall(web, 'POST', { revision, action: 'listPrompts', serverName: 'demo' })
      expect(prompts.status).toBe(200)
      const promptBody = prompts.json() as {
        prompts: Array<{ name: string; description?: string; arguments?: Array<{ name: string; required?: boolean }> }>
      }
      expect(promptBody.prompts).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: 'greeting',
          description: 'Greet a person by name.',
          arguments: expect.arrayContaining([expect.objectContaining({ name: 'name', required: true })]),
        }),
      ]))

      const invalid = await adminCall(web, 'POST', { revision, action: 'authorize', serverName: 'demo' })
      expect(invalid.status).toBe(400)
      expect((invalid.json() as { error: string }).error).toContain('OAuth is not configured')
    } finally {
      await h.dispose()
    }
  }, 30_000)

  it('starts OAuth from the admin action, reports pending, and connects after the browser callback', async () => {
    const backend = await startFakeHttpServer('modern')
    const oauth = await startOAuthProtectedServer(backend.url)
    const credentials = createOAuthCredentials()
    const web = createConsentWebServer()
    const h = createTestContext({
      credentials,
      webServer: web.server,
      configEditor: { configuration: () => [], async editRow() {} },
    })
    web.attach(h)
    try {
      await apply(h.ctx, resolveConfig({
        demo: httpConfig(oauth.mcpUrl, { oauth: { scope: 'mcp:read' } }),
      }))
      await waitForStatus(h, /^demo: authorizing /m)
      const initial = await adminCall(web, 'GET')
      expect(initial.status).toBe(200)
      expect((initial.json() as { runtime: { demo: { status: { state: string } } } })
        .runtime.demo.status.state).toBe('authorizing')
      const revision = (initial.json() as { revision: string }).revision

      const started = await adminCall(web, 'POST', { revision, action: 'authorize', serverName: 'demo' })
      expect(started.status).toBe(200)
      expect(started.json()).toMatchObject({ ok: true, action: 'authorize', serverName: 'demo', outcome: 'pending' })
      const open = await waitForStatus(h, /open https?:\/\//)
      const authorizationUrl = /open (https?:\/\/\S+)/.exec(open)![1]!
      expect(openUrlMock).toHaveBeenCalledWith(authorizationUrl)
      await approveOAuthInBrowser(authorizationUrl, web)
      await waitUntil(() => h.tools.has('mcp__demo__echo'), 5_000)

      const connected = await adminCall(web, 'GET')
      const runtime = (connected.json() as { runtime: Record<string, { status: { state: string }; tools: Array<{ name: string }> }> }).runtime
      expect(runtime.demo).toMatchObject({ status: { state: 'connected' } })
      expect(runtime.demo!.tools.some(tool => tool.name === 'mcp__demo__echo')).toBe(true)

      const opensBeforeLogout = openUrlMock.mock.calls.length
      const loggedOut = await adminCall(web, 'POST', { revision, action: 'logout', serverName: 'demo' })
      expect(loggedOut.status).toBe(200)
      expect(loggedOut.json()).toMatchObject({ ok: true, action: 'logout', serverName: 'demo', outcome: 'cleared' })
      expect(credentials.records.size).toBe(0)
      expect(openUrlMock.mock.calls.length).toBe(opensBeforeLogout)
      const afterLogout = await adminCall(web, 'GET')
      const afterRuntime = (afterLogout.json() as { runtime: Record<string, { status: { state: string; authorizationUrl?: string } }> }).runtime
      expect(afterRuntime.demo!.status).toMatchObject({ state: 'authorizing' })
      expect(afterRuntime.demo!.status.authorizationUrl).toBeUndefined()
    } finally {
      await h.dispose()
      await oauth.close()
      await backend.close()
    }
  }, 30_000)

  it('honors server enablement and per-tool switches, and reports tool schema, timeout and task metadata', async () => {
    const web = createConsentWebServer()
    const h = createTestContext({
      webServer: web.server,
      configEditor: { configuration: () => [], async editRow() {} },
    })
    try {
      await apply(h.ctx, resolveConfig({
        demo: stdioConfig('modern', { disabledTools: ['echo'], toolCallTimeoutMs: 4321 }),
        off: stdioConfig('modern', { enabled: false }),
        tasky: {
          transport: 'stdio', command: process.execPath, args: [LEGACY_TASK_SERVER], toolCallTimeoutMs: 4321,
        },
      }))
      await waitUntil(() => h.tools.has('mcp__demo__add'), 5_000)
      await waitUntil(() => h.tools.has('mcp__tasky__legacy_task_echo'), 5_000)

      const summary = await statusText(h)
      expect(summary).toContain('off: disabled')
      expect(h.tools.has('mcp__demo__echo')).toBe(false)
      expect(h.tools.has('mcp__off__echo')).toBe(false)
      const detail = await commandText(h, 'mcp-connector', 'status demo')
      expect(detail).toContain('mcp__demo__add')
      expect(detail).not.toContain('mcp__demo__echo')

      type RuntimeTool = {
        name: string
        rawName: string
        description: string
        inputSchema: Record<string, unknown>
        timeoutMs: number
        taskSupport: string | null
        enabled: boolean
      }
      type Runtime = Record<string, { status: { state: string }; tools: RuntimeTool[] }>

      const listed = await adminCall(web, 'GET')
      expect(listed.status).toBe(200)
      const data = listed.json() as { revision: string; runtime: Runtime }
      const runtime = data.runtime
      expect(runtime.off!.status).toEqual({ state: 'disabled' })
      expect(runtime.off!.tools).toEqual([])

      const echo = runtime.demo!.tools.find(tool => tool.name === 'mcp__demo__echo')
      expect(echo).toMatchObject({
        rawName: 'echo',
        enabled: false,
        timeoutMs: 4321,
        taskSupport: null,
      })
      expect(echo!.inputSchema).toMatchObject({
        type: 'object',
        properties: { text: { type: 'string' } },
      })
      expect(runtime.demo!.tools.find(tool => tool.name === 'mcp__demo__add')).toMatchObject({ enabled: true })
      expect(runtime.tasky!.tools.find(tool => tool.rawName === 'legacy_task_echo')).toMatchObject({
        enabled: true,
        timeoutMs: 4321,
        taskSupport: 'required',
      })

      const blocked = await adminCall(web, 'POST', { revision: data.revision, action: 'reconnect', serverName: 'off' })
      expect(blocked.status).toBe(400)
      expect((blocked.json() as { error: string }).error).toContain('disabled')
    } finally {
      await h.dispose()
    }
  }, 30_000)
})
