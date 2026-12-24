import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createMcpClient, type McpClient } from '../src/index.js'

const fixture = fileURLToPath(new URL('./fixtures/echo-server.mjs', import.meta.url))
const clients: McpClient[] = []

function makeClient(): McpClient {
  const client = createMcpClient({
    servers: {
      demo: {
        transport: 'stdio', command: process.execPath, args: [fixture], env: {},
        reconnect: { enabled: false, initialDelayMs: 100, maxDelayMs: 1000, maxAttempts: 1 },
        toolCallTimeoutMs: 5000, elicitationTimeoutMs: 5000, elicitationQuestionTimeoutMs: 1000,
      },
    },
    clientInfo: { name: 'host-neutral-smoke', version: '1.0.0' },
  })
  clients.push(client)
  return client
}

afterEach(async () => {
  for (const client of clients.splice(0)) await client.stop()
})

describe('standalone core runtime', () => {
  it('starts without DSH, discovers tools, calls one and stops', async () => {
    const client = makeClient()
    const events: string[] = []
    client.subscribe(event => events.push(event.type))
    await client.start()
    expect(client.getStatus('demo')?.state).toBe('connected')
    expect(client.listTools('demo').map(tool => tool.name)).toEqual(['echo', 'sha'])
    const result = await client.callTool('demo', 'echo', { text: 'standalone' }, undefined, { id: 'host-turn-1' })
    expect((result as { content: Array<{ text?: string }> }).content[0]?.text).toBe('echo:standalone')
    expect(events).toContain('started')
    await client.stop()
    expect(client.sessions.size).toBe(0)
    expect(events.at(-1)).toBe('stopped')
  })
})


describe('host-provided elicitation port', () => {
  it('relays a server question to the embedding host without DSH', async () => {
    const elicitFixture = fileURLToPath(new URL('./fixtures/elicit-server.mjs', import.meta.url))
    let seen: { message: string; contextId: string | undefined } | undefined
    const client = createMcpClient({
      servers: {
        ask: {
          transport: 'stdio', command: process.execPath, args: [elicitFixture], env: {},
          reconnect: { enabled: false, initialDelayMs: 100, maxDelayMs: 1000, maxAttempts: 1 },
          toolCallTimeoutMs: 5000, elicitationTimeoutMs: 5000, elicitationQuestionTimeoutMs: 1000,
        },
      },
      sessionOptions: () => ({
        elicit: async (request, _signal, context) => {
          seen = { message: request.params.message, contextId: context?.id }
          return { action: 'accept', content: { answer: 'from-host' } }
        },
      }),
    })
    clients.push(client)
    await client.start()
    const raw = await client.callTool('ask', 'ask', { prompt: 'What is your answer?' }, undefined, { id: 'host-conversation-7' })
    const text = (raw as { content: Array<{ text?: string }> }).content[0]?.text ?? ''
    expect(seen).toEqual({ message: 'What is your answer?', contextId: 'host-conversation-7' })
    expect(JSON.parse(text)).toMatchObject({ action: 'accept', content: { answer: 'from-host' } })
  })
})

describe('core architecture boundary', () => {
  it('has no host imports and can be loaded via its own package entry', async () => {
    const { readFile, readdir } = await import('node:fs/promises')
    const path = await import('node:path')
    const root = path.resolve(import.meta.dirname, '..')
    const files = await readdir(path.join(root, 'src'))
    for (const file of files.filter(name => name.endsWith('.ts'))) {
      const text = await readFile(path.join(root, 'src', file), 'utf8')
      expect(text, file).not.toMatch(/@deepseek-ai\//)
      expect(text, file).not.toMatch(/dsh-mcp-client|\/mcp-connector|dsh_mcp_client_tasks/)
    }
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
    expect(Object.keys(pkg.dependencies ?? {}).some(name => name.startsWith('@deepseek-ai/'))).toBe(false)
    const imported = await import('@insky2005/mcp-client-core')
    expect(typeof imported.createMcpClient).toBe('function')
    expect(typeof imported.McpSession).toBe('function')
  })
})
