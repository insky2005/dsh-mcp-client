import { describe, expect, it } from 'vitest'
import {
  Config,
  DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
  DEFAULT_ELICITATION_TIMEOUT_MS,
  DEFAULT_TOOL_CALL_TIMEOUT_MS,
} from '../src/config.js'

function validate(input: unknown): { value?: unknown; messages?: string[] } {
  const result = (Config as unknown as {
    '~standard': { validate(value: unknown): { value?: unknown; issues?: Array<{ message: string }> } }
  })['~standard'].validate(input)
  if (result.issues !== undefined) return { messages: result.issues.map(issue => issue.message) }
  return { value: result.value }
}

function messages(input: unknown): string[] {
  const result = validate(input)
  expect(result.messages, `expected validation issues for ${JSON.stringify(input)}`).toBeDefined()
  return result.messages!
}

describe('Config schema', () => {
  it('defaults a missing servers map to {}', () => {
    expect(validate({}).value).toEqual({ servers: {} })
  })

  it('fills stdio defaults', () => {
    const result = validate({ servers: { demo: { transport: 'stdio', command: 'node' } } }) as {
      value: { servers: { demo: Record<string, unknown> } }
    }
    expect(result.value.servers.demo).toEqual({
      transport: 'stdio',
      enabled: true,
      disabledTools: [],
      command: 'node',
      args: [],
      env: {},
      toolCallTimeoutMs: DEFAULT_TOOL_CALL_TIMEOUT_MS,
      elicitationTimeoutMs: DEFAULT_ELICITATION_TIMEOUT_MS,
      elicitationQuestionTimeoutMs: DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
      reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30_000, maxAttempts: 10 },
    })
  })

  it('fills streamable-http defaults', () => {
    const result = validate({
      servers: { remote: { transport: 'streamable-http', url: 'http://127.0.0.1:3333/mcp' } },
    }) as { value: { servers: { remote: Record<string, unknown> } } }
    expect(result.value.servers.remote).toEqual({
      transport: 'streamable-http',
      enabled: true,
      disabledTools: [],
      url: 'http://127.0.0.1:3333/mcp',
      headers: {},
      toolCallTimeoutMs: DEFAULT_TOOL_CALL_TIMEOUT_MS,
      elicitationTimeoutMs: DEFAULT_ELICITATION_TIMEOUT_MS,
      elicitationQuestionTimeoutMs: DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
      reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30_000, maxAttempts: 10 },
    })
  })

  it('keeps explicit args, env, cwd, headers and timeout', () => {
    const result = validate({
      servers: {
        demo: {
          transport: 'stdio',
          command: 'node',
          args: ['server.js'],
          env: { KEY: 'value' },
          cwd: '/tmp',
          toolCallTimeoutMs: 5000,
          elicitationTimeoutMs: 7000,
          elicitationQuestionTimeoutMs: 900,
        },
        remote: {
          transport: 'streamable-http',
          url: 'https://example.test/mcp',
          headers: { 'X-Test': '1' },
          toolCallTimeoutMs: 1234,
          elicitationTimeoutMs: 8000,
          elicitationQuestionTimeoutMs: 1000,
        },
      },
    }) as { value: { servers: Record<string, Record<string, unknown>> } }
    expect(result.value.servers.demo.args).toEqual(['server.js'])
    expect(result.value.servers.demo.env).toEqual({ KEY: 'value' })
    expect(result.value.servers.demo.cwd).toBe('/tmp')
    expect(result.value.servers.demo.toolCallTimeoutMs).toBe(5000)
    expect(result.value.servers.demo.elicitationTimeoutMs).toBe(7000)
    expect(result.value.servers.demo.elicitationQuestionTimeoutMs).toBe(900)
    expect(result.value.servers.remote.headers).toEqual({ 'X-Test': '1' })
    expect(result.value.servers.remote.toolCallTimeoutMs).toBe(1234)
    expect(result.value.servers.remote.elicitationTimeoutMs).toBe(8000)
    expect(result.value.servers.remote.elicitationQuestionTimeoutMs).toBe(1000)
  })

  it.each(['', 'has space', 'a'.repeat(33), 'dot.name', '中文'])(
    'rejects invalid serverName %j',
    (serverName) => {
      expect(messages({ servers: { [serverName]: { transport: 'stdio', command: 'node' } } })
        .some(message => message.includes('serverName'))).toBe(true)
    },
  )

  it('rejects names that differ only by case, "-" or "_"', () => {
    const result = messages({
      servers: {
        'foo-bar': { transport: 'stdio', command: 'node' },
        FOO_BAR: { transport: 'stdio', command: 'node' },
      },
    })
    expect(result.some(message => message.includes('conflicts with'))).toBe(true)
  })

  it('rejects unknown top-level and per-transport fields', () => {
    expect(messages({ foo: true }).some(message => message.includes('unknown config field'))).toBe(true)
    expect(messages({ servers: { x: { transport: 'stdio', command: 'node', url: 'http://x' } } })
      .some(message => message.includes('unknown server field "url"'))).toBe(true)
    expect(messages({ servers: { x: { transport: 'streamable-http', url: 'http://x', command: 'node' } } })
      .some(message => message.includes('unknown server field "command"'))).toBe(true)
    expect(messages({ servers: { x: { transport: 'stdio', command: 'node', extra: false } } })
      .some(message => message.includes('unknown server field "extra"'))).toBe(true)
  })

  it('accepts a per-server enabled switch and per-tool disabled names', () => {
    const result = validate({
      servers: {
        paused: { transport: 'stdio', command: 'node', enabled: false },
        filtered: {
          transport: 'streamable-http',
          url: 'https://example.test/mcp',
          enabled: true,
          disabledTools: ['dangerous', 'verbose'],
        },
      },
    }) as { value: { servers: Record<string, Record<string, unknown>> } }
    expect(result.value.servers.paused!.enabled).toBe(false)
    expect(result.value.servers.paused!.disabledTools).toEqual([])
    expect(result.value.servers.filtered!.enabled).toBe(true)
    expect(result.value.servers.filtered!.disabledTools).toEqual(['dangerous', 'verbose'])
  })

  it('rejects malformed disabledTools and non-boolean enabled', () => {
    expect(messages({ servers: { x: { transport: 'stdio', command: 'node', enabled: 'no' } } })
      .some(message => message.includes('enabled'))).toBe(true)
    expect(messages({ servers: { x: { transport: 'stdio', command: 'node', disabledTools: 'echo' } } })
      .some(message => message.includes('disabledTools'))).toBe(true)
    expect(messages({ servers: { x: { transport: 'stdio', command: 'node', disabledTools: [''] } } })
      .some(message => message.includes('disabledTools'))).toBe(true)
    expect(messages({ servers: { x: { transport: 'stdio', command: 'node', disabledTools: ['echo', 'echo'] } } })
      .some(message => message.includes('duplicate'))).toBe(true)
  })

  it('rejects missing required transport fields', () => {
    expect(messages({ servers: { x: { transport: 'stdio' } } }).length).toBeGreaterThan(0)
    expect(messages({ servers: { x: { transport: 'streamable-http' } } }).length).toBeGreaterThan(0)
    expect(messages({ servers: { x: { transport: 'websocket', url: 'http://x' } } }).length).toBeGreaterThan(0)
  })

  it('rejects malformed URLs and non-http(s) URLs', () => {
    expect(messages({ servers: { x: { transport: 'streamable-http', url: 'not a url' } } })
      .some(message => message.includes('valid absolute URL'))).toBe(true)
    expect(messages({ servers: { x: { transport: 'streamable-http', url: 'file:///tmp/x' } } })
      .some(message => message.includes('http or https'))).toBe(true)
  })

  it.each([0, -1, 1.5, Number.NaN])('rejects invalid timeout %s', (toolCallTimeoutMs) => {
    expect(messages({
      servers: { x: { transport: 'stdio', command: 'node', toolCallTimeoutMs } },
    }).some(message => message.includes('positive integer'))).toBe(true)
  })

  it.each(['elicitationTimeoutMs', 'elicitationQuestionTimeoutMs'] as const)(
    'rejects invalid %s',
    (field) => {
      expect(messages({
        servers: { x: { transport: 'stdio', command: 'node', [field]: 0 } },
      }).some(message => message.includes(field))).toBe(true)
    },
  )
  it('merges partial reconnect and OAuth settings with their defaults', () => {
    const result = validate({ servers: { remote: {
      transport: 'streamable-http',
      url: 'https://example.test/mcp',
      oauth: { scope: 'mcp:read' },
      reconnect: { initialDelayMs: 25 },
    } } }) as { value: { servers: { remote: Record<string, unknown> } } }
    expect(result.value.servers.remote.reconnect).toEqual({
      enabled: true,
      initialDelayMs: 25,
      maxDelayMs: 30_000,
      maxAttempts: 10,
    })
    expect(result.value.servers.remote.oauth).toEqual({
      scope: 'mcp:read',
      requestTimeoutMs: 10_000,
      authorizationTimeoutMs: 600_000,
    })
  })

  it('rejects invalid reconnect policies and OAuth settings', () => {
    expect(messages({ servers: { x: {
      transport: 'stdio', command: 'node', reconnect: { initialDelayMs: 100, maxDelayMs: 50 },
    } } }).some(message => message.includes('initialDelayMs'))).toBe(true)
    expect(messages({ servers: { x: {
      transport: 'stdio', command: 'node', reconnect: { maxAttempts: 0 },
    } } }).some(message => message.includes('maxAttempts'))).toBe(true)
    expect(messages({ servers: { x: {
      transport: 'streamable-http', url: 'https://example.test/mcp', oauth: { authorizationTimeoutMs: 0 },
    } } }).some(message => message.includes('authorizationTimeoutMs'))).toBe(true)
    expect(messages({ servers: { x: {
      transport: 'stdio', command: 'node', oauth: {},
    } } }).some(message => message.includes('unknown server field "oauth"'))).toBe(true)
    expect(messages({ servers: { x: {
      transport: 'streamable-http', url: 'https://example.test/mcp', oauth: {},
      headers: { Authorization: 'Bearer static' },
    } } }).some(message => message.includes('cannot be combined'))).toBe(true)
  })

  it('validates credential template syntax while allowing templated URLs', () => {
    expect(validate({ servers: { x: {
      transport: 'streamable-http',
      url: '${credential:BASE_URL}/mcp',
      headers: { Authorization: 'Bearer ${credential:TOKEN}' },
    } } }).messages).toBeUndefined()
    expect(messages({ servers: { x: {
      transport: 'streamable-http', url: 'https://example.test/${not-a-credential}',
    } } }).some(message => message.includes('not a credential template'))).toBe(true)
    expect(messages({ servers: { x: {
      transport: 'stdio', command: 'node', args: ['${credential:lowercase-is-invalid}'],
    } } }).some(message => message.includes('not a credential template'))).toBe(true)
  })

  it('validates oauth client registration settings', () => {
    const valid = validate({ servers: { x: {
      transport: 'streamable-http',
      url: 'https://example.test/mcp',
      oauth: {
        clientRegistration: 'cimd',
        clientMetadataUrl: 'https://client.example.test/oauth/client-metadata.json',
      },
    } } }) as { value?: { servers: { x: { oauth: Record<string, unknown> } } }; messages?: string[] }
    expect(valid.messages).toBeUndefined()
    expect(valid.value?.servers.x.oauth.clientRegistration).toBe('cimd')
    expect(valid.value?.servers.x.oauth.clientMetadataUrl).toBe('https://client.example.test/oauth/client-metadata.json')

    expect(messages({ servers: { x: {
      transport: 'streamable-http', url: 'https://example.test/mcp',
      oauth: { clientRegistration: 'cimd' },
    } } }).some(message => message.includes('clientMetadataUrl'))).toBe(true)
    expect(messages({ servers: { x: {
      transport: 'streamable-http', url: 'https://example.test/mcp',
      oauth: { clientRegistration: 'cimd', clientMetadataUrl: 'http://client.example.test/metadata' },
    } } }).some(message => message.includes('clientMetadataUrl'))).toBe(true)
    expect(messages({ servers: { x: {
      transport: 'streamable-http', url: 'https://example.test/mcp',
      oauth: { clientMetadataUrl: 'https://client.example.test' },
    } } }).some(message => message.includes('clientMetadataUrl'))).toBe(true)
  })

})
