import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import { createMcpHandler, legacyStatelessFallback } from '@modelcontextprotocol/server'
import { createFakeServer } from './fake-server.js'
import { McpConnection } from '../src/connection.js'
import { Config as ConfigSchema } from '../src/config.js'

function resolveConfig(servers: Record<string, unknown>): any {
  const result = (ConfigSchema as any)['~standard'].validate({ servers })
  if (result.issues !== undefined) throw new Error(JSON.stringify(result.issues))
  return result.value
}

async function startCaptured(mode: 'modern' | 'legacy') {
  const seen: any[] = []
  const handler = mode === 'modern'
    ? (() => { const mcp = createMcpHandler(() => createFakeServer(), { legacy: 'stateless' }); return (request: Request) => mcp.fetch(request) })()
    : legacyStatelessFallback(() => createFakeServer())
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(Buffer.from(c as Uint8Array))
    const raw = Buffer.concat(chunks)
    let body: any = undefined
    try { body = raw.length > 0 ? JSON.parse(raw.toString()) : undefined } catch {}
    seen.push({ method: body?.method, body })
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v))
    const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: req.method === 'GET' ? undefined : raw })
    const response = await handler(request)
    res.statusCode = response.status
    response.headers.forEach((v, k) => res.setHeader(k, v))
    if (response.body !== null) for await (const chunk of response.body) res.write(Buffer.from(chunk as Uint8Array))
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address() as any
  const andClose = async () => { await new Promise<void>((r) => server.close(() => r())) }
  return { url: `http://127.0.0.1:${addr.port}/mcp`, seen, close: andClose }
}

describe('wire probe', () => {
  it('modern requests omit legacy tasks capability', async () => {
    const s = await startCaptured('modern')
    const config = resolveConfig({ probe: { transport: 'streamable-http', url: s.url, toolCallTimeoutMs: 10000 } })
    const conn = new McpConnection('probe', config.servers.probe, {})
    await conn.connect()
    await conn.callTool('echo', { text: 'hi' }, new AbortController().signal)
    const caps = s.seen.map(x => x.body?.params?._meta?.['io.modelcontextprotocol/clientCapabilities'])
    for (const c of caps) { expect(c).toBeTruthy(); expect(c).not.toHaveProperty('tasks'); expect(c.extensions?.['io.modelcontextprotocol/tasks']).toEqual({}) }
    await conn.dispose(); await s.close()
  })
  it('legacy initialize still advertises the legacy tasks capability', async () => {
    const s = await startCaptured('legacy')
    const config = resolveConfig({ probe: { transport: 'streamable-http', url: s.url, toolCallTimeoutMs: 10000 } })
    const conn = new McpConnection('probe', config.servers.probe, {})
    await conn.connect()
    const init = s.seen.find(x => x.method === 'initialize')
    expect(init?.body?.params?.capabilities?.tasks).toEqual({ list: {}, cancel: {} })
    await conn.dispose(); await s.close()
  })
})