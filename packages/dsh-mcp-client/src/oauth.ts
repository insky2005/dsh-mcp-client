/**
 * DSH WebServer callback binding for MCP OAuth. The protocol and durable state
 * live in @insky2005/mcp-client-core; this module only adapts the DSH surface.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import type { UrlConsentWebServer } from './url-consent.js'

/** Legacy callback path kept for compatibility with existing tests/records. */
export const OAUTH_CALLBACK_PATH = '/dsh-mcp-client/oauth/callback'

/** DCR-trusted MCP OAuth callback prefix; the suffix is the SHA-256 of the credential key. */
export const OAUTH_CALLBACK_PREFIX = '/mcp/oauth/callback/'

const CALLBACK_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>DSH</title>'
  + '<style>body{font:15px/1.6 system-ui,sans-serif;max-width:32em;margin:20vh auto;padding:0 1em}</style></head><body>'
  + '<p>OAuth callback received. You can close this page and return to DSH.</p>'
  + '<p>已收到授权。可以关闭此页，回到 DSH 查看连接结果。</p></body></html>'
const CALLBACK_INVALID = 'This OAuth callback is invalid, expired, or has already been used.'

interface PendingAuthorization {
  path: string
  resolve(value: { code: string; iss: string | undefined }): void
  reject(error: Error): void
}

/** The pre-routing DSH WebServer request middleware used for cross-site OAuth callbacks. */
export type OAuthRequestMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => Promise<void>,
) => Promise<void> | void

/** Anonymous DSH WebServer route that delivers one authorization code to the waiting flow. */
export class OAuthCallbackBroker {
  private readonly pending = new Map<string, PendingAuthorization>()
  private readonly unregister: Array<() => void>
  private disposed = false

  constructor(
    private readonly webServer: UrlConsentWebServer,
    registerMiddleware?: (handler: OAuthRequestMiddleware) => () => void,
  ) {
    if (registerMiddleware !== undefined) {
      // Authorization servers redirect here by a cross-site browser
      // navigation. DSH's route admission refuses that navigation, so the
      // built-in OAuth flow answers at the pre-routing request event instead
      // (same approach as DSH's own MCP client) and only for callback paths.
      this.unregister = [registerMiddleware(async (req, res, next) => {
        if (!isCallbackPath(req.url)) { await next(); return }
        this.handle(req, res)
      })]
    } else {
      const route = (path: string) => webServer.register({
        kind: 'prefix',
        path,
        auth: 'anonymous',
        handler: (req, res) => {
          if (isCallbackPath(req.url)) this.handle(req, res)
          else {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
            res.end('Not found')
          }
        },
      })
      this.unregister = [route(OAUTH_CALLBACK_PATH), route('/mcp/oauth/callback')]
    }
  }

  /** Legacy shared redirect URI; new flows use {@link redirectUriFor}. */
  get redirectUri(): string {
    return this.redirectUriFor(OAUTH_CALLBACK_PATH)
  }

  /** Full callback URI for a DCR-trusted callback path. */
  redirectUriFor(path: string): string {
    return new URL(path, this.webServer.getOrigin()).href
  }

  /** Register one state value and return its callback promise plus a disposer. */
  wait(state: string, path = OAUTH_CALLBACK_PATH): {
    code: Promise<{ code: string; iss: string | undefined }>
    dispose(): void
  } {
    if (this.disposed) throw new Error('the OAuth callback route is disposed')
    let resolve!: (value: { code: string; iss: string | undefined }) => void
    let reject!: (error: Error) => void
    const code = new Promise<{ code: string; iss: string | undefined }>((done, fail) => { resolve = done; reject = fail })
    void code.catch(() => undefined)
    const item: PendingAuthorization = { path, resolve, reject }
    this.pending.set(state, item)
    let finished = false
    const remove = (): void => { this.pending.delete(state) }
    return {
      code,
      dispose: () => {
        if (finished) return
        finished = true
        remove()
      },
    }
  }

  /** Remove a pending state and reject it with a readable failure. */
  cancel(state: string, error: Error): void {
    const item = this.pending.get(state)
    if (item === undefined) return
    this.pending.delete(state)
    item.reject(error)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const dispose of this.unregister) dispose()
    for (const [state, item] of this.pending) {
      this.pending.delete(state)
      item.reject(new Error('OAuth callback route disposed'))
    }
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    let target: URL
    try { target = new URL(req.url ?? '/', 'http://localhost') } catch { target = new URL('http://localhost/') }
    const state = target.searchParams.get('state') ?? ''
    const pathname = target.pathname
    let key: string | undefined
    let item: PendingAuthorization | undefined
    for (const [candidate, pending] of this.pending) {
      if (sameState(candidate, state)) { key = candidate; item = pending; break }
    }
    const reply = (status: number): void => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      })
      res.end(req.method === 'HEAD' ? undefined : status === 200 ? CALLBACK_HTML : CALLBACK_INVALID)
    }
    if (key === undefined || item === undefined || item.path !== pathname || req.method !== 'GET') { reply(400); return }
    this.pending.delete(key)

    const error = target.searchParams.get('error')
    const code = target.searchParams.get('code')
    if (error !== null || code === null || code === '') {
      reply(400)
      item.reject(new Error(error === null
        ? 'OAuth callback did not include an authorization code'
        : `OAuth authorization was rejected (${error})`))
      return
    }
    reply(200)
    item.resolve({ code, iss: target.searchParams.get('iss') ?? undefined })
  }
}

function isCallbackPath(target: string | undefined): boolean {
  try {
    const path = new URL(target ?? '/', 'http://localhost').pathname
    return path === OAUTH_CALLBACK_PATH || /^\/mcp\/oauth\/callback\/[0-9a-f]{64}$/.test(path)
  } catch { return false }
}

function sameState(expected: string, received: string): boolean {
  const a = Buffer.from(expected)
  const b = Buffer.from(received)
  return a.length === b.length && timingSafeEqual(a, b)
}

export {
  McpOAuth, oauthCallbackPath, oauthCredentialKey,
  type McpOAuthOptions, type OAuthAcquireResult, type OAuthCallbacks,
  type OAuthCredentialStore, type OAuthPendingResult, type OAuthTokenResult,
} from '@insky2005/mcp-client-core'
