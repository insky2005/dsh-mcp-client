import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { OAuthCallbackBroker, type OAuthRequestMiddleware } from '../src/oauth.js'

function response(): { res: ServerResponse; status(): number | undefined } {
  let status: number | undefined
  const res = {
    writeHead(code: number) { status = code; return this },
    end() { return this },
  } as unknown as ServerResponse
  return { res, status: () => status }
}

describe('OAuthCallbackBroker', () => {
  it('uses the pre-routing request middleware only for the exact callback path', async () => {
    let middleware: OAuthRequestMiddleware | undefined
    const broker = new OAuthCallbackBroker({
      getOrigin: () => 'http://127.0.0.1:4321',
      register: () => () => undefined,
    }, handler => {
      middleware = handler
      return () => { middleware = undefined }
    })
    const newPath = '/mcp/oauth/callback/' + 'a'.repeat(64)
    expect(broker.redirectUriFor(newPath)).toBe('http://127.0.0.1:4321' + newPath)
    const next = vi.fn(async () => undefined)
    const other = response()
    await middleware!({ url: '/mcp', method: 'GET' } as IncomingMessage, other.res, next)
    expect(next).toHaveBeenCalledOnce()

    const waiting = broker.wait('state-1', newPath)
    const callback = response()
    await middleware!({
      url: newPath + '?state=state-1&code=abc&iss=https%3A%2F%2Fissuer.test',
      method: 'GET',
    } as IncomingMessage, callback.res, next)
    expect(callback.status()).toBe(200)
    await expect(waiting.code).resolves.toEqual({ code: 'abc', iss: 'https://issuer.test' })
    expect(next).toHaveBeenCalledOnce()
    waiting.dispose()
    broker.dispose()
    expect(middleware).toBeUndefined()
  })

  it('rejects a mismatched state without consuming the pending flow', async () => {
    let middleware: OAuthRequestMiddleware | undefined
    const broker = new OAuthCallbackBroker({
      getOrigin: () => 'http://127.0.0.1:4321',
      register: () => () => undefined,
    }, handler => { middleware = handler; return () => undefined })
    const legacyPath = '/dsh-mcp-client/oauth/callback'
    const waiting = broker.wait('expected-state', legacyPath)
    const rejected = response()
    await middleware!({
      url: legacyPath + '?state=wrong&code=abc',
      method: 'GET',
    } as IncomingMessage, rejected.res, async () => undefined)
    expect(rejected.status()).toBe(400)
    const accepted = response()
    await middleware!({
      url: legacyPath + '?state=expected-state&code=right',
      method: 'GET',
    } as IncomingMessage, accepted.res, async () => undefined)
    await expect(waiting.code).resolves.toEqual({ code: 'right', iss: undefined })
    waiting.dispose()
    broker.dispose()
  })
})
