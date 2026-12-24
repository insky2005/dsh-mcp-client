import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.js'
import { exportConfigTransfer, parseConfigTransfer, validateConfigServers } from '../src/config-transfer.js'

function normalized(servers: Record<string, unknown>): Record<string, unknown> {
  const result = (Config as unknown as {
    '~standard': { validate(value: unknown): { value?: unknown; issues?: Array<{ message: string }> } }
  })['~standard'].validate({ servers })
  if (result.issues !== undefined) throw new Error(result.issues.map(issue => issue.message).join('\n'))
  return (result.value as { servers: Record<string, unknown> }).servers
}

describe('config import/export transfer', () => {
  it('exports a portable mcpServers document with DSH fields under x-dsh', () => {
    const servers = normalized({
      local: {
        transport: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { TOKEN: '${credential:TOKEN}' },
        cwd: '/tmp',
        enabled: false,
        disabledTools: ['danger'],
        toolCallTimeoutMs: 1234,
        elicitationTimeoutMs: 2222,
        elicitationQuestionTimeoutMs: 333,
        reconnect: { enabled: false, initialDelayMs: 25, maxDelayMs: 50, maxAttempts: 2 },
      },
      remote: {
        transport: 'streamable-http',
        url: 'https://example.test/mcp',
        headers: { 'X-Test': '1' },
        oauth: { scope: 'mcp:read', clientId: 'client', requestTimeoutMs: 1000, authorizationTimeoutMs: 2000 },
      },
    })
    const exported = exportConfigTransfer(servers, 'json')
    expect(exported.filename).toBe('mcp.json')
    const document = JSON.parse(exported.text) as { mcpServers: Record<string, Record<string, unknown>> }
    expect(document.mcpServers.local).toMatchObject({
      type: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: '${credential:TOKEN}' }, cwd: '/tmp',
    })
    expect(document.mcpServers.local['x-dsh']).toMatchObject({
      enabled: false, disabledTools: ['danger'], toolCallTimeoutMs: 1234, elicitationTimeoutMs: 2222,
      elicitationQuestionTimeoutMs: 333,
    })
    expect(document.mcpServers.remote).toMatchObject({
      type: 'http', url: 'https://example.test/mcp', headers: { 'X-Test': '1' },
    })
    expect(document.mcpServers.remote!['x-dsh']).toMatchObject({
      oauth: { scope: 'mcp:read', clientId: 'client', requestTimeoutMs: 1000, authorizationTimeoutMs: 2000 },
    })
  })

  it('round-trips JSON and YAML exports without losing DSH settings', () => {
    const servers = normalized({
      local: { transport: 'stdio', command: 'node', args: ['server.js'], disabledTools: ['danger'], enabled: false },
      remote: { transport: 'streamable-http', url: 'https://example.test/mcp', oauth: { scope: 'mcp:read' } },
    })
    for (const format of ['json', 'yaml'] as const) {
      const exported = exportConfigTransfer(servers, format)
      expect(exported.filename).toBe(format === 'json' ? 'mcp.json' : 'mcp.yaml')
      const parsed = parseConfigTransfer(exported.text, format)
      expect(parsed.format).toBe(format)
      expect(parsed.warnings).toEqual([])
      expect(parsed.servers).toEqual(servers)
    }
  })

  it('imports common mcpServers shapes and infers missing transport type', () => {
    const text = JSON.stringify({
      mcpServers: {
        cli: { type: 'stdio', command: 'npx', args: ['-y', 'server'], env: { A: '1' } },
        inferredStdio: { command: 'node' },
        remote: { type: 'http', url: 'https://example.test/mcp', headers: { X: '1' } },
        remoteLong: { type: 'streamable-http', url: 'https://example.test/mcp2' },
        inferredHttp: { url: 'https://example.test/mcp3' },
        off: { command: 'node', disabled: true },
        extended: {
          type: 'stdio', command: 'node',
          'x-dsh': { enabled: false, disabledTools: ['echo'], reconnect: { enabled: false, initialDelayMs: 25, maxDelayMs: 50, maxAttempts: 1 } },
        },
      },
    })
    const parsed = parseConfigTransfer(text, 'json')
    expect(parsed.warnings).toEqual([])
    const servers = parsed.servers as Record<string, Record<string, unknown>>
    expect(servers.cli).toMatchObject({ transport: 'stdio', command: 'npx', args: ['-y', 'server'], env: { A: '1' } })
    expect(servers.inferredStdio).toMatchObject({ transport: 'stdio', command: 'node' })
    expect(servers.remote).toMatchObject({ transport: 'streamable-http', url: 'https://example.test/mcp', headers: { X: '1' } })
    expect(servers.remoteLong).toMatchObject({ transport: 'streamable-http' })
    expect(servers.inferredHttp).toMatchObject({ transport: 'streamable-http' })
    expect(servers.off).toMatchObject({ transport: 'stdio', enabled: false })
    expect(servers.extended).toMatchObject({ transport: 'stdio', enabled: false, disabledTools: ['echo'] })
    expect(servers.extended!.reconnect).toMatchObject({ enabled: false, initialDelayMs: 25, maxDelayMs: 50, maxAttempts: 1 })
  })

  it('accepts the VS Code servers shape and reports ignored standard fields', () => {
    const parsed = parseConfigTransfer(JSON.stringify({
      servers: {
        alpha: { type: 'stdio', command: 'node', extra: 'ignored' },
        beta: { type: 'http', url: 'https://example.test/mcp' },
      },
      inputs: [{ id: 'token', type: 'promptString' }],
    }), 'json')
    expect(parsed.warnings).toEqual(['server "alpha": ignored unknown field "extra"'])
    expect(parsed.servers).toMatchObject({
      alpha: { transport: 'stdio', command: 'node' },
      beta: { transport: 'streamable-http', url: 'https://example.test/mcp' },
    })
  })

  it('parses YAML and translates validation errors into readable import failures', () => {
    const parsed = parseConfigTransfer([
      'servers:',
      '  demo:',
      '    transport: streamable-http',
      '    url: https://example.test/mcp',
      '    enabled: false',
      '',
    ].join('\n'), 'yaml')
    expect(parsed.format).toBe('yaml')
    expect(parsed.servers).toMatchObject({ demo: { transport: 'streamable-http', enabled: false } })
    expect(() => parseConfigTransfer('{ not json', 'json')).toThrow(/Invalid JSON/)
    expect(() => parseConfigTransfer('[]', 'json')).toThrow(/JSON\/YAML object/)
    expect(() => parseConfigTransfer('{ "servers": {}, "mcpServers": {} }', 'json')).toThrow(/exactly one/)
    expect(() => parseConfigTransfer('{ "mcpServers": { "x": { "type": "sse", "url": "https://x" } } }', 'json'))
      .toThrow(/SSE transport is not supported/)
    expect(() => parseConfigTransfer('{ "mcpServers": { "x": { "type": "stdio" } } }', 'json'))
      .toThrow(/command/)
    expect(validateConfigServers(parsed.servers)).toMatchObject({
      demo: { transport: 'streamable-http', url: 'https://example.test/mcp', enabled: false },
    })
  })
})
