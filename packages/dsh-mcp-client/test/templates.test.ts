import { describe, expect, it } from 'vitest'
import type { ServerConfig } from '../src/config.js'
import {
  assertTemplateSyntax,
  MissingCredentialError,
  resolveServerConfig,
  SecretRedactor,
} from '../src/templates.js'

const reconnect = { enabled: false, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 }

function values(entries: Record<string, string>): { resolve(ref: string): Promise<{ value: string } | undefined> } {
  return { async resolve(ref) { const value = entries[ref]; return value === undefined ? undefined : { value } } }
}

describe('credential templates', () => {
  it('expands stdio command, args, env and cwd without mutating the configured object', async () => {
    const redactor = new SecretRedactor()
    const raw: ServerConfig = {
      transport: 'stdio',
      command: '${credential:BIN}',
      args: ['--token', '${credential:TOKEN}', 'plain'],
      env: { TOKEN: 'x-${credential:TOKEN}', LITERAL: 'ok' },
      cwd: '${credential:CWD}',
      reconnect,
      toolCallTimeoutMs: 1000,
      elicitationTimeoutMs: 1000,
      elicitationQuestionTimeoutMs: 1000,
    }
    const resolved = await resolveServerConfig(raw, 'demo', values({
      BIN: '/usr/local/bin/server',
      TOKEN: 's3cr3t value',
      CWD: '/tmp/work',
    }), redactor, new AbortController().signal)
    expect(resolved).toMatchObject({
      transport: 'stdio',
      command: '/usr/local/bin/server',
      args: ['--token', 's3cr3t value', 'plain'],
      env: { TOKEN: 'x-s3cr3t value', LITERAL: 'ok' },
      cwd: '/tmp/work',
    })
    expect(raw.transport === 'stdio' ? raw.command : '').toBe('${credential:BIN}')
    expect(redactor.redact('token=s3cr3t value encoded=s3cr3t%20value')).toBe('token=[redacted] encoded=[redacted]')
  })

  it('expands Streamable HTTP url and header values', async () => {
    const redactor = new SecretRedactor()
    const resolved = await resolveServerConfig({
      transport: 'streamable-http',
      url: 'https://example.test/${credential:PATH}',
      headers: { Authorization: 'Bearer ${credential:TOKEN}', 'X-Static': 'yes' },
      reconnect,
      toolCallTimeoutMs: 1000,
      elicitationTimeoutMs: 1000,
      elicitationQuestionTimeoutMs: 1000,
    }, 'remote', values({ PATH: 'mcp', TOKEN: 'abc123' }), redactor, new AbortController().signal)
    expect(resolved.transport === 'streamable-http' ? resolved.url : '').toBe('https://example.test/mcp')
    expect(resolved.transport === 'streamable-http' ? resolved.headers : {}).toEqual({
      Authorization: 'Bearer abc123',
      'X-Static': 'yes',
    })
  })

  it('reports a missing credential by name without leaking any configured secret', async () => {
    await expect(resolveServerConfig({
      transport: 'stdio',
      command: 'node',
      args: ['${credential:PRESENT}', '${credential:MISSING}'],
      env: {},
      reconnect,
      toolCallTimeoutMs: 1000,
      elicitationTimeoutMs: 1000,
      elicitationQuestionTimeoutMs: 1000,
    }, 'demo', values({ PRESENT: 'do-not-print-this' }), new SecretRedactor(), new AbortController().signal))
      .rejects.toMatchObject({ code: 'MCP_CREDENTIAL_NOT_FOUND' })
    await expect(resolveServerConfig({
      transport: 'streamable-http',
      url: 'https://example.test/${credential:MISSING}',
      headers: {},
      reconnect,
      toolCallTimeoutMs: 1000,
      elicitationTimeoutMs: 1000,
      elicitationQuestionTimeoutMs: 1000,
    }, 'remote', undefined, new SecretRedactor(), new AbortController().signal))
      .rejects.toBeInstanceOf(MissingCredentialError)
    await expect(resolveServerConfig({
      transport: 'streamable-http',
      url: 'https://example.test/${credential:MISSING}',
      headers: {},
      reconnect,
      toolCallTimeoutMs: 1000,
      elicitationTimeoutMs: 1000,
      elicitationQuestionTimeoutMs: 1000,
    }, 'remote', undefined, new SecretRedactor(), new AbortController().signal))
      .rejects.toThrow(/credential "MISSING".*credentials service/)
  })

  it('rejects malformed template syntax instead of leaving a partial substitution', () => {
    expect(() => assertTemplateSyntax('${credential:GOOD}', 'args[0]')).not.toThrow()
    expect(() => assertTemplateSyntax('${env:NOT_A_CREDENTIAL}', 'args[0]')).toThrow(/not a credential template/)
    expect(() => assertTemplateSyntax('${credential:lowercase-is-not-valid}', 'env.KEY')).toThrow()
  })
})
