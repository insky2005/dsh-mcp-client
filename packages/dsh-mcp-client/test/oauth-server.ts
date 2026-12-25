/**
 * Small OAuth 2.1 authorization server + protected MCP proxy used by the
 * integration tests. It implements discovery, dynamic client registration,
 * authorization-code + PKCE handoff (the test acts as the browser), token
 * exchange and refresh, while forwarding `/mcp` to the real fake MCP server.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'

export interface FakeOAuthServer {
  origin: string
  mcpUrl: string
  registrations(): number
  registeredClientNames(): string[]
  authorizations(): number
  tokenRequests(): Array<Record<string, string>>
  refreshes(): number
  currentAccessToken(): string | undefined
  expireAccessToken(): void
  setAvailable(available: boolean): void
  /** Require these scopes on every authenticated MCP request; answer 403 otherwise. */
  requireScope(scope: string | undefined): void
  close(): Promise<void>
}

interface Client {
  client_id: string
  redirect_uris: string[]
}

interface Code {
  clientId: string
  redirectUri: string
  scope?: string
}

export interface FakeOAuthServerOptions {
  /** Advertise client_id_metadata_document_supported and accept an HTTPS URL as client_id. */
  clientIdMetadataDocumentSupported?: boolean
}

export async function startOAuthProtectedServer(
  backendUrl: string,
  options: FakeOAuthServerOptions = {},
): Promise<FakeOAuthServer> {
  const backend = new URL(backendUrl)
  const clientIdMetadataDocumentSupported = options.clientIdMetadataDocumentSupported === true
  let origin = ''
  let registrationCount = 0
  const registeredClientNames: string[] = []
  let authorizationCount = 0
  let refreshCount = 0
  let latestAccessToken: string | undefined
  const clients = new Map<string, Client>()
  const codes = new Map<string, Code>()
  const refreshTokens = new Map<string, string>()
  const acceptedAccessTokens = new Set<string>()
  const accessTokenScopes = new Map<string, string>()
  const requests: Array<Record<string, string>> = []
  let available = true
  let requiredScope: string | undefined

  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }

  const issue = (scope = 'mcp:read'): Record<string, unknown> => {
    const accessToken = `access-${randomUUID()}`
    const refreshToken = `refresh-${randomUUID()}`
    acceptedAccessTokens.add(accessToken)
    accessTokenScopes.set(accessToken, scope)
    refreshTokens.set(refreshToken, scope)
    latestAccessToken = accessToken
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: refreshToken,
      scope,
    }
  }

  const readBody = async (req: IncomingMessage): Promise<Buffer> => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
    return Buffer.concat(chunks)
  }

  const proxyMcp = async (req: IncomingMessage, res: ServerResponse, chunks: Buffer[]): Promise<void> => {
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined || ['host', 'connection', 'content-length'].includes(name)) continue
      if (Array.isArray(value)) for (const item of value) headers.append(name, item)
      else headers.set(name, value)
    }
    const abort = new AbortController()
    req.once('close', () => abort.abort())
    const response = await fetch(new URL(req.url ?? '/', backend.origin), {
      method: req.method ?? 'GET',
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : chunks.length === 0 ? undefined : chunks,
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
          const part = await reader.read()
          if (part.done) break
          res.write(Buffer.from(part.value))
        }
      } finally {
        reader.releaseLock()
      }
    }
    res.end()
  }

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      try {
        if (url.pathname === '/mcp') {
          const authorization = req.headers.authorization ?? ''
          const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
          const chunks = await readBody(req)
          if (!available) {
            res.writeHead(503, { 'content-type': 'text/plain' })
            res.end('temporarily unavailable')
            return
          }
          if (!acceptedAccessTokens.has(token)) {
            res.writeHead(401, {
              'www-authenticate': `Bearer realm="fake-oauth", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
              'content-type': 'text/plain',
            })
            res.end('Unauthorized')
            return
          }
          if (requiredScope !== undefined) {
            const granted = new Set((accessTokenScopes.get(token) ?? '').split(/\s+/).filter(Boolean))
            const missing = requiredScope.split(/\s+/).filter(scope => scope !== '' && !granted.has(scope))
            if (missing.length > 0) {
              res.writeHead(403, {
                'www-authenticate': `Bearer realm="fake-oauth", error="insufficient_scope", scope="${requiredScope}", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
                'content-type': 'text/plain',
              })
              res.end('Insufficient scope')
              return
            }
          }
          await proxyMcp(req, res, chunks)
          return
        }

        if (url.pathname === '/.well-known/oauth-protected-resource'
          || url.pathname === '/.well-known/oauth-protected-resource/mcp'
          || url.pathname.startsWith('/.well-known/oauth-protected-resource/')) {
          json(res, 200, {
            resource: `${origin}/mcp`,
            authorization_servers: [origin],
            scopes_supported: ['mcp:read'],
            bearer_methods_supported: ['header'],
          })
          return
        }

        if (url.pathname === '/.well-known/oauth-authorization-server'
          || url.pathname === '/.well-known/openid-configuration'
          || url.pathname.startsWith('/.well-known/oauth-authorization-server/')) {
          json(res, 200, {
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            registration_endpoint: `${origin}/register`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
            scopes_supported: ['mcp:read', 'mcp:write', 'offline_access'],
            client_id_metadata_document_supported: clientIdMetadataDocumentSupported,
          })
          return
        }

        if (url.pathname === '/register' && req.method === 'POST') {
          const metadata = JSON.parse((await readBody(req)).toString('utf8')) as {
            client_name?: string
            redirect_uris?: string[]
            scope?: string
          }
          if (typeof metadata.client_name === 'string') registeredClientNames.push(metadata.client_name)
          const client: Client = {
            client_id: `test-client-${++registrationCount}`,
            redirect_uris: metadata.redirect_uris ?? [],
          }
          clients.set(client.client_id, client)
          json(res, 201, {
            client_id: client.client_id,
            client_id_issued_at: Math.floor(Date.now() / 1000),
            redirect_uris: client.redirect_uris,
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
            ...metadata.scope === undefined ? {} : { scope: metadata.scope },
          })
          return
        }

        if (url.pathname === '/authorize' && req.method === 'GET') {
          const redirectUri = url.searchParams.get('redirect_uri')
          const clientId = url.searchParams.get('client_id')
          const state = url.searchParams.get('state')
          let urlClientId = false
          if (clientIdMetadataDocumentSupported && clientId !== null) {
            try {
              const parsed = new URL(clientId)
              urlClientId = parsed.protocol === 'https:' && parsed.pathname !== '/' && parsed.pathname !== ''
            } catch {
              urlClientId = false
            }
          }
          if (redirectUri === null || clientId === null || state === null || clientId === ''
            || (!clients.has(clientId) && !urlClientId)) {
            res.writeHead(400, { 'content-type': 'text/plain' })
            res.end('invalid authorization request')
            return
          }
          authorizationCount += 1
          const code = `code-${randomUUID()}`
          codes.set(code, {
            clientId,
            redirectUri,
            ...url.searchParams.get('scope') === null ? {} : { scope: url.searchParams.get('scope') as string },
          })
          const redirect = new URL(redirectUri)
          redirect.searchParams.set('code', code)
          redirect.searchParams.set('state', state)
          redirect.searchParams.set('iss', origin)
          res.writeHead(302, { location: redirect.href, 'cache-control': 'no-store' })
          res.end()
          return
        }

        if (url.pathname === '/token' && req.method === 'POST') {
          const form = new URLSearchParams((await readBody(req)).toString('utf8'))
          const record = Object.fromEntries(form.entries())
          requests.push(record)
          if (form.get('grant_type') === 'authorization_code') {
            const code = form.get('code') ?? ''
            const saved = codes.get(code)
            if (saved === undefined || saved.redirectUri !== form.get('redirect_uri')
              || saved.clientId !== form.get('client_id')) {
              json(res, 400, { error: 'invalid_grant', error_description: 'unknown or invalid authorization code' })
              return
            }
            codes.delete(code)
            json(res, 200, issue(saved.scope ?? 'mcp:read'))
            return
          }
          if (form.get('grant_type') === 'refresh_token') {
            const refreshToken = form.get('refresh_token') ?? ''
            const scope = refreshTokens.get(refreshToken)
            if (scope === undefined) {
              json(res, 400, { error: 'invalid_grant', error_description: 'unknown refresh token' })
              return
            }
            refreshCount += 1
            refreshTokens.delete(refreshToken)
            json(res, 200, issue(form.get('scope') ?? scope))
            return
          }
          json(res, 400, { error: 'unsupported_grant_type' })
          return
        }

        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
      } catch (error) {
        if (!res.headersSent) json(res, 500, { error: 'server_error', error_description: String(error) })
        else res.destroy()
      }
    })()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  origin = `http://127.0.0.1:${port}`

  return {
    origin,
    mcpUrl: `${origin}/mcp`,
    registrations: () => registrationCount,
    registeredClientNames: () => [...registeredClientNames],
    authorizations: () => authorizationCount,
    tokenRequests: () => [...requests],
    refreshes: () => refreshCount,
    currentAccessToken: () => latestAccessToken,
    expireAccessToken: () => {
      if (latestAccessToken !== undefined) acceptedAccessTokens.delete(latestAccessToken)
    },
    setAvailable: (next) => { available = next },
    requireScope: (scope) => { requiredScope = scope },
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    },
  }
}
