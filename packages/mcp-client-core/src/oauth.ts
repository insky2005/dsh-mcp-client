/**
 * Host-neutral Streamable HTTP OAuth: discovery, dynamic client registration,
 * authorization-code + PKCE, refresh policy and the durable record state.
 * Browser callbacks and secret storage are supplied through ports.
 */
import { createHash, randomBytes } from 'node:crypto'
import {
  auth, OAuthError, OAuthErrorCode, refreshAuthorization, validateClientMetadataUrl,
  type AuthProvider, type FetchLike, type OAuthClientInformationMixed, type OAuthClientMetadata,
  type OAuthClientProvider, type OAuthDiscoveryState, type StoredOAuthClientInformation, type StoredOAuthTokens,
} from '@modelcontextprotocol/client'
import { z } from 'zod'
import type { McpOAuthConfig } from './config.js'

/** OAuth callback operations a host provides. */
export interface OAuthCallbackBroker {
  /** Full redirect URI for a registered callback path. */
  redirectUriFor(path: string): string
  /** Register one state and return its callback promise plus a disposer. */
  wait(state: string, path?: string): {
    code: Promise<{ code: string; iss: string | undefined }>
    dispose(): void
  }
}

export interface McpOAuthOptions {
  /** Prefix for the credential store namespace (host owns the actual store). */
  credentialNamespace?: string
  /** Public client name sent during dynamic client registration. */
  clientName?: string
  /** Override callback path; by default it is derived from the credential key. */
  callbackPath?: string
}

export const OAUTH_CALLBACK_PREFIX = '/mcp/oauth/callback/'

/** Stable key derived from server identity and configured endpoint; never from a secret. */
export function oauthCredentialKey(serverName: string, rawUrl: string, namespace = 'mcp-client-core'): string {
  const digest = createHash('sha256').update(JSON.stringify([serverName, rawUrl])).digest('hex').slice(0, 32)
  return `${namespace}/oauth-${digest}`
}

export function oauthCallbackPath(credentialKey: string): string {
  return OAUTH_CALLBACK_PREFIX + createHash('sha256').update(credentialKey).digest('hex')
}

const TokenSchema = z.object({
  access_token: z.string(),
  token_type: z.string().optional(),
  refresh_token: z.string().optional(),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
}).passthrough()

const OAuthRecordSchema = z.object({
  version: z.literal(1),
  type: z.literal('mcp-oauth'),
  serverUrl: z.string(),
  redirectUri: z.string(),
  configuredClientId: z.string().optional(),
  configuredScope: z.string().optional(),
  configuredClientRegistration: z.string().optional(),
  configuredClientMetadataUrl: z.string().optional(),
  /** Scope union requested after a 403 insufficient_scope challenge (SEP-2350). */
  stepUpScope: z.string().optional(),
  issuer: z.string().optional(),
  clientInformation: z.record(z.string(), z.unknown()).optional(),
  discoveryState: z.unknown().optional(),
  resource: z.string().optional(),
  tokens: TokenSchema.optional(),
  expiresAt: z.number().optional(),
}).passthrough()

type OAuthRecord = z.infer<typeof OAuthRecordSchema>

/** Merge space-delimited OAuth scopes, keeping first-seen order and dropping blanks. */
function unionScopes(...values: Array<string | undefined>): string | undefined {
  const merged: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    for (const scope of (value ?? '').split(/\s+/)) {
      if (scope === '' || seen.has(scope)) continue
      seen.add(scope)
      merged.push(scope)
    }
  }
  return merged.length === 0 ? undefined : merged.join(' ')
}

/** Credentials-provider record operations needed by OAuth. */
export interface OAuthCredentialStore {
  readRecord(key: string): Promise<{ kind: string; payload: unknown } | undefined>
  modifyRecord(
    key: string,
    mutate: (current: { kind: string; payload: unknown } | undefined) => Promise<{ kind: string; payload: unknown } | undefined>,
  ): Promise<{ kind: string; payload: unknown } | undefined>
  deleteRecord?(key: string): Promise<void>
}

export interface OAuthTokenResult {
  kind: 'token'
  token: string
}

export interface OAuthPendingResult {
  kind: 'pending'
  authorizationUrl: string
}

export type OAuthAcquireResult = OAuthTokenResult | OAuthPendingResult

export interface OAuthCallbacks {
  /** The browser should be opened at this URL and the host should expose it in status. */
  onAuthorizationUrl(url: string): void
  /** The callback + token exchange completed and a fresh token is stored. */
  onAuthorized(): void
  /** Authorization timed out, was denied, or failed before a token was stored. */
  onFailed(error: Error): void
}

/** Require HTTPS, except loopback HTTP which is allowed for local development. */
export function assertOAuthUrl(value: string | URL): void {
  const url = new URL(value)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('OAuth requires HTTPS except for loopback HTTP')
  }
}

/**
 * One server's OAuth owner. A credential key is derived from the server name
 * and configured endpoint (never from resolved secret values).
 */
export class McpOAuth {
  readonly key: string
  private readonly config: McpOAuthConfig
  private readonly credentials: OAuthCredentialStore
  private readonly redirectUri: string
  private readonly callbackPath: string
  private readonly lifecycle = new AbortController()
  private pending: { url: string; completion: Promise<void> } | undefined
  private refreshChain: Promise<void> = Promise.resolve()
  private closed = false
  private secretSink?: (value: string | undefined) => void
  /** Scope union widened by a 403 insufficient_scope challenge, if any. */
  private stepUpScope: string | undefined

  private readonly clientName: string

  constructor(
    private readonly serverName: string,
    rawUrl: string,
    config: McpOAuthConfig,
    credentials: OAuthCredentialStore,
    private readonly broker: OAuthCallbackBroker,
    options: McpOAuthOptions = {},
  ) {
    this.config = {
      ...config,
      requestTimeoutMs: config.requestTimeoutMs ?? 10_000,
      authorizationTimeoutMs: config.authorizationTimeoutMs ?? 600_000,
    }
    if (this.config.clientMetadataUrl !== undefined) {
      try {
        validateClientMetadataUrl(this.config.clientMetadataUrl)
      } catch (error) {
        throw new Error(`${this.prefix()}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (this.config.clientId === undefined && this.config.clientRegistration === 'cimd'
      && this.config.clientMetadataUrl === undefined) {
      throw new Error(`${this.prefix()}: oauth.clientRegistration is "cimd" but oauth.clientMetadataUrl is not set`)
    }
    this.credentials = credentials
    this.key = oauthCredentialKey(serverName, rawUrl, options.credentialNamespace)
    this.callbackPath = options.callbackPath ?? oauthCallbackPath(this.key)
    this.clientName = options.clientName ?? 'MCP Client'
    this.redirectUri = broker.redirectUriFor(this.callbackPath)
  }

  /** Whether an interactive browser flow currently owns this server's grant. */
  get hasPendingAuthorization(): boolean { return this.pending !== undefined }

  /** Route every token read or written by this owner into the connection redactor. */
  setSecretSink(sink: (value: string | undefined) => void): this {
    this.secretSink = sink
    return this
  }

  private rememberRecordSecrets(record: OAuthRecord): void {
    this.secretSink?.(record.tokens?.access_token)
    this.secretSink?.(record.tokens?.refresh_token)
    const clientSecret = record.clientInformation?.client_secret
    if (typeof clientSecret === 'string') this.secretSink?.(clientSecret)
  }

  private prefix(): string { return `mcp-client(${this.serverName})` }

  private registrationMode(): 'auto' | 'cimd' | 'dcr' {
    return this.config.clientRegistration ?? 'auto'
  }

  /** The CIMD URL handed to the SDK, or undefined when this mode must not use it. */
  private cimdUrl(): string | undefined {
    if (this.config.clientId !== undefined) return undefined
    if (this.config.clientRegistration === 'dcr') return undefined
    return this.config.clientMetadataUrl
  }

  private usable(record: OAuthRecord | undefined, serverUrl: string): OAuthRecord | undefined {
    // A host web server may use a fresh loopback port after a restart, so the
    // redirect URI is intentionally NOT part of token/record identity. Access
    // tokens and refresh tokens are independent of that ephemeral port; only a
    // fresh interactive authorization needs the current callback URI.
    if (record === undefined || record.serverUrl !== serverUrl) return undefined
    if ((record.configuredClientId ?? '') !== (this.config.clientId ?? '')
      || (record.configuredScope ?? '') !== (this.config.scope ?? '')
      || (record.configuredClientRegistration ?? 'auto') !== this.registrationMode()
      || (record.configuredClientMetadataUrl ?? '') !== (this.config.clientMetadataUrl ?? '')) return undefined
    return record
  }

  /** Read and validate the OAuth record for the current resolved endpoint. */
  async read(serverUrl: string): Promise<OAuthRecord | undefined> {
    const raw = await this.credentials.readRecord(this.key)
    if (raw?.kind !== 'grant') return undefined
    const parsed = OAuthRecordSchema.safeParse(raw.payload)
    if (!parsed.success) return undefined
    const record = this.usable(parsed.data, serverUrl)
    if (record !== undefined) {
      if (record.stepUpScope !== undefined) this.stepUpScope = record.stepUpScope
      this.rememberRecordSecrets(record)
    }
    return record
  }

  /** The scope to request next: the configured scope, widened after a challenge. */
  private requestedScope(): string | undefined {
    return this.stepUpScope ?? this.config.scope
  }

  /**
   * Remember the scope set from a 403 insufficient_scope WWW-Authenticate
   * challenge (SEP-2350). RFC 6749 section 6 does not let a refresh widen scope,
   * so the caller must run an interactive authorization with this union.
   */
  async addChallengeScope(serverUrl: string, requiredScope: string): Promise<string | undefined> {
    const record = await this.read(serverUrl)
    const union = unionScopes(this.stepUpScope, this.config.scope, record?.tokens?.scope, requiredScope)
    if (union === undefined) return undefined
    this.stepUpScope = union
    await this.update(serverUrl, { stepUpScope: union })
    return union
  }

  private async update(serverUrl: string, patch: Partial<OAuthRecord>): Promise<OAuthRecord> {
    let result: OAuthRecord | undefined
    await this.credentials.modifyRecord(this.key, async (current) => {
      const parsed = current?.kind === 'grant' ? OAuthRecordSchema.safeParse(current.payload) : undefined
      const base: OAuthRecord = parsed?.success && this.usable(parsed.data, serverUrl) !== undefined
        ? parsed.data
        : {
            version: 1,
            type: 'mcp-oauth',
            serverUrl,
            redirectUri: this.redirectUri,
            ...this.config.clientId === undefined ? {} : { configuredClientId: this.config.clientId },
            ...this.config.scope === undefined ? {} : { configuredScope: this.config.scope },
            configuredClientRegistration: this.registrationMode(),
            configuredClientMetadataUrl: this.config.clientMetadataUrl ?? '',
          }
      result = { ...base, ...patch }
      return { kind: 'grant', payload: JSON.parse(JSON.stringify(result)) as unknown }
    })
    if (result === undefined) throw new Error(`${this.prefix()}: OAuth credential record was not written`)
    this.rememberRecordSecrets(result)
    return result
  }

  private async saveTokens(serverUrl: string, tokens: StoredOAuthTokens): Promise<void> {
    await this.update(serverUrl, {
      tokens: tokens as unknown as OAuthRecord['tokens'],
      expiresAt: typeof tokens.expires_in === 'number' ? Date.now() + tokens.expires_in * 1000 : undefined,
    })
  }

  private async clearTokens(serverUrl: string): Promise<void> {
    await this.update(serverUrl, { tokens: undefined, expiresAt: undefined })
  }

  /**
   * Forget every persisted part of this server's OAuth state: access and
   * refresh tokens, dynamic client registration and discovery metadata. No
   * network request is made; the next explicit authorization starts from a
   * clean record, which also avoids retrying a stale client registration.
   */
  async clearCredentials(): Promise<void> {
    const prior = this.refreshChain.catch(() => undefined)
    const clear = prior.then(async () => {
      this.stepUpScope = undefined
      if (this.credentials.deleteRecord !== undefined) {
        await this.credentials.deleteRecord(this.key)
        return
      }
      // Compatibility for stores that only implement read/modify: blank the
      // same fields that make up the usable grant without deleting the row.
      const raw = await this.credentials.readRecord(this.key)
      if (raw?.kind !== 'grant') return
      const parsed = OAuthRecordSchema.safeParse(raw.payload)
      if (!parsed.success) return
      await this.update(parsed.data.serverUrl, {
        tokens: undefined,
        expiresAt: undefined,
        clientInformation: undefined,
        discoveryState: undefined,
        resource: undefined,
        issuer: undefined,
        stepUpScope: undefined,
      })
    })
    this.refreshChain = clear.catch(() => undefined)
    await clear
  }

  private fetchFor(signal: AbortSignal): FetchLike {
    return async (url, init) => {
      signal.throwIfAborted()
      assertOAuthUrl(url)
      return await fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(this.config.requestTimeoutMs),
          ...init?.signal === undefined || init.signal === null ? [] : [init.signal],
        ]),
      })
    }
  }

  private async refresh(serverUrl: string, signal: AbortSignal, force = false): Promise<string | undefined> {
    const record = await this.read(serverUrl)
    if (record?.tokens === undefined) return undefined
    const tokens = record.tokens
    if (!force && record.expiresAt !== undefined && record.expiresAt > Date.now() + 30_000) return tokens.access_token
    if (tokens.refresh_token === undefined) return undefined
    const clientInformation = record.clientInformation as OAuthClientInformationMixed | undefined
    if (clientInformation === undefined) return undefined
    const metadata = (record.discoveryState as OAuthDiscoveryState | undefined)?.authorizationServerMetadata
    const issuer = record.issuer ?? metadata?.issuer
    try {
      let refreshed: StoredOAuthTokens | undefined
      await (this.refreshChain = this.refreshChain.then(async () => {
        if (this.closed) return
        const current = await this.read(serverUrl)
        if (current?.tokens?.refresh_token === undefined) return
        const issued = await refreshAuthorization(issuer as string, {
          ...metadata === undefined ? {} : { metadata: metadata as never },
          clientInformation,
          refreshToken: current.tokens.refresh_token,
          ...current.resource === undefined ? {} : { resource: current.resource },
          fetchFn: this.fetchFor(signal),
        })
        refreshed = { ...issued, issuer } as StoredOAuthTokens
        await this.saveTokens(serverUrl, refreshed)
      })).catch(async (error: unknown) => {
        const code = error instanceof OAuthError ? error.code : undefined
        if (code === OAuthErrorCode.InvalidGrant || code === OAuthErrorCode.InvalidDpopProof) {
          // The grant is permanently unusable. Clearing it turns the next
          // passive reconnect into the explicit `authorizing` state rather
          // than retrying the same dead refresh token until maxAttempts.
          await this.clearTokens(serverUrl)
          return
        }
        if (code === OAuthErrorCode.InvalidClient || code === OAuthErrorCode.UnauthorizedClient) {
          await this.update(serverUrl, { clientInformation: undefined, tokens: undefined, expiresAt: undefined })
          return
        }
        throw new Error(`${this.prefix()}: OAuth token refresh failed: ${errorText(error)}`)
      })
      if (refreshed !== undefined) return refreshed.access_token
      const after = await this.read(serverUrl)
      return after?.tokens?.access_token
    } catch (error) {
      // Do not discard a refresh token for a transient network failure. The
      // SDK's OAuth wrapper invalidates tokens only for invalid_grant and our
      // provider below performs that durable invalidation.
      throw error
    }
  }

  /** Use a stored token or refresh it; undefined means interactive authorization is required. */
  async tryAccessToken(serverUrl: string, signal: AbortSignal): Promise<string | undefined> {
    const record = await this.read(serverUrl)
    if (record?.tokens === undefined) return undefined
    if (record.expiresAt === undefined || record.expiresAt > Date.now() + 30_000) {
      return record.tokens.access_token
    }
    const refreshed = await this.refresh(serverUrl, signal)
    if (refreshed === undefined) {
      await this.clearTokens(serverUrl)
      return undefined
    }
    return refreshed
  }

  /** Current bearer token, refreshing an expired grant before a request. */
  async getAccessToken(serverUrl: string, signal: AbortSignal): Promise<string> {
    const token = await this.tryAccessToken(serverUrl, signal)
    if (token === undefined) throw new Error(`${this.prefix()}: OAuth authorization is required`)
    return token
  }

  /** Refresh after a resource server rejects the current token with 401. */
  async onUnauthorized(serverUrl: string, signal: AbortSignal): Promise<void> {
    const token = await this.refresh(serverUrl, signal, true)
    if (token === undefined) {
      await this.clearTokens(serverUrl)
      throw new Error(`${this.prefix()}: OAuth authorization expired; re-authorization is required`)
    }
  }

  /** Passive AuthProvider installed on the Streamable HTTP transport. */
  transportAuth(serverUrl: string, signal: AbortSignal): AuthProvider {
    return {
      token: async () => await this.getAccessToken(serverUrl, signal),
      onUnauthorized: async () => { await this.onUnauthorized(serverUrl, signal) },
    }
  }

  private provider(serverUrl: string, redirectUri: string, state: string, flow: { codeVerifier?: string; authorizationUrl?: URL }): OAuthClientProvider {
    return {
      redirectUrl: redirectUri,
      ...this.cimdUrl() === undefined ? {} : { clientMetadataUrl: this.cimdUrl() },
      clientMetadata: {
        client_name: this.clientName,
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        ...this.requestedScope() === undefined ? {} : { scope: this.requestedScope() },
      } satisfies OAuthClientMetadata,
      state: () => state,
      clientInformation: async () => {
        const record = await this.read(serverUrl)
        if (record?.clientInformation !== undefined) return record.clientInformation as unknown as StoredOAuthClientInformation
        if (this.config.clientId !== undefined) return { client_id: this.config.clientId }
        return undefined
      },
      saveClientInformation: async (information) => {
        await this.update(serverUrl, { clientInformation: information as unknown as Record<string, unknown> })
      },
      tokens: async () => {
        const record = await this.read(serverUrl)
        return record?.tokens as unknown as StoredOAuthTokens | undefined
      },
      saveTokens: async (tokens, ctx) => {
        const issuer = tokens.issuer ?? ctx?.issuer
        await this.update(serverUrl, {
          tokens: tokens as unknown as OAuthRecord['tokens'],
          expiresAt: typeof tokens.expires_in === 'number' ? Date.now() + tokens.expires_in * 1000 : undefined,
          ...issuer === undefined ? {} : { issuer },
        })
      },
      redirectToAuthorization: (url) => { flow.authorizationUrl = url },
      saveCodeVerifier: (verifier) => { flow.codeVerifier = verifier },
      codeVerifier: () => {
        if (flow.codeVerifier === undefined) throw new Error(`${this.prefix()}: OAuth code verifier is unavailable`)
        return flow.codeVerifier
      },
      saveDiscoveryState: async (discovery) => {
        if (this.config.clientId === undefined && this.registrationMode() === 'cimd') {
          const metadata = discovery.authorizationServerMetadata as unknown as Record<string, unknown> | undefined
          if (metadata?.client_id_metadata_document_supported !== true) {
            throw new Error(
              `${this.prefix()}: oauth.clientRegistration is "cimd" but the authorization server does not advertise client_id_metadata_document_supported`,
            )
          }
        }
        await this.update(serverUrl, {
          discoveryState: discovery,
          ...discovery.authorizationServerMetadata?.issuer === undefined ? {} : { issuer: discovery.authorizationServerMetadata.issuer },
        })
      },
      discoveryState: async () => (await this.read(serverUrl))?.discoveryState as OAuthDiscoveryState | undefined,
      saveResourceUrl: async (resource) => { await this.update(serverUrl, { resource }) },
      invalidateCredentials: async (scope) => {
        if (scope === 'tokens' || scope === 'all') {
          await this.update(serverUrl, { tokens: undefined, expiresAt: undefined })
        }
        if (scope === 'client' || scope === 'all') {
          await this.update(serverUrl, { clientInformation: undefined })
        }
        if (scope === 'verifier' || scope === 'all') {
          flow.codeVerifier = undefined
        }
        if (scope === 'discovery' || scope === 'all') {
          await this.update(serverUrl, { discoveryState: undefined, resource: undefined, issuer: undefined })
        }
      },
    }
  }

  /**
   * Return a usable token, or start the browser flow and resolve to `pending`.
   * `onAuthorized` is called from the background callback+exchange completion.
   */
  async acquireToken(
    serverUrl: string,
    signal: AbortSignal,
    callbacks: OAuthCallbacks,
    force = false,
  ): Promise<OAuthAcquireResult> {
    if (this.closed) throw new Error(`${this.prefix()}: OAuth is disposed`)
    if (!force) {
      try {
        const token = await this.getAccessToken(serverUrl, signal)
        return { kind: 'token', token }
      } catch {
        // Missing, expired and unrefreshable grants all move through the
        // interactive authorization flow below. A failed refresh has already
        // cleared the unusable token.
      }
    }
    if (this.pending !== undefined) {
      callbacks.onAuthorizationUrl(this.pending.url)
      return { kind: 'pending', authorizationUrl: this.pending.url }
    }

    if (force) {
      // An explicit authorization is a request for a fresh grant. Ensure the SDK
      // cannot satisfy auth() from an existing token and hand it to the
      // browser again (with consent where the authorization server requires).
      await this.clearTokens(serverUrl)
    }

    // An explicit interactive authorization must use the callback URI of this
    // process. A client registration is bound to the redirect URI it was
    // registered with, so drop only the old client binding (and stale tokens)
    // while keeping the durable record under the same credential key.
    const existing = await this.read(serverUrl)
    if (existing !== undefined && existing.redirectUri !== this.redirectUri) {
      await this.update(serverUrl, {
        redirectUri: this.redirectUri,
        clientInformation: undefined,
        tokens: undefined,
        expiresAt: undefined,
      })
    }

    const state = randomBytes(32).toString('base64url')
    const flow: { codeVerifier?: string; authorizationUrl?: URL } = {}
    const provider = this.provider(serverUrl, this.redirectUri, state, flow)
    const fetchFn = this.fetchFor(signal)
    const result = await auth(provider, {
      serverUrl,
      ...this.requestedScope() === undefined ? {} : { scope: this.requestedScope() },
      fetchFn,
    })
    if (result === 'AUTHORIZED') {
      const token = await this.getAccessToken(serverUrl, signal)
      return { kind: 'token', token }
    }
    const authorizationUrl = flow.authorizationUrl?.href
    if (authorizationUrl === undefined) throw new Error(`${this.prefix()}: OAuth authorization did not produce a URL`)
    const waiting = this.broker.wait(state, this.callbackPath)
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), this.config.authorizationTimeoutMs)
    timer.unref?.()
    const combined = AbortSignal.any([signal, this.lifecycle.signal, timeout.signal])
    const completion = (async () => {
      try {
        const callback = await raceAbort(waiting.code, combined)
        const authorized = await auth(provider, {
          serverUrl,
          authorizationCode: callback.code,
          ...callback.iss === undefined ? {} : { iss: callback.iss },
          ...this.requestedScope() === undefined ? {} : { scope: this.requestedScope() },
          fetchFn: this.fetchFor(combined),
        })
        if (authorized !== 'AUTHORIZED') throw new Error(`${this.prefix()}: OAuth token exchange did not authorize`)
        const record = await this.read(serverUrl)
        if (record?.tokens?.access_token === undefined) throw new Error(`${this.prefix()}: OAuth token exchange stored no token`)
        if (this.closed) return
        callbacks.onAuthorized()
      } catch (error) {
        if (this.closed) return
        callbacks.onFailed(new Error(timeout.signal.aborted
          ? `${this.prefix()}: OAuth authorization timed out after ${this.config.authorizationTimeoutMs} ms`
          : `${this.prefix()}: OAuth authorization failed: ${errorText(error)}`))
      } finally {
        clearTimeout(timer)
        waiting.dispose()
        if (this.pending?.url === authorizationUrl) this.pending = undefined
      }
    })()
    this.pending = { url: authorizationUrl, completion }
    callbacks.onAuthorizationUrl(authorizationUrl)
    return { kind: 'pending', authorizationUrl }
  }

  /** Stop pending browser work; the owning connection's lifecycle does the same through its signal. */
  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.lifecycle.abort(new Error('OAuth owner disposed'))
    this.pending = undefined
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('OAuth authorization was aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(new Error('OAuth authorization was aborted')) }
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}
