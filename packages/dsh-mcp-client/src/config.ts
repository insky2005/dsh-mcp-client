/**
 * Validation and defaults for the plugin's `config.servers` map.
 *
 * The Schemastery schema gives the loader proper field paths and defaults;
 * the final transform adds the cross-field rules Schemastery cannot express:
 * unknown keys, server-name collisions modulo case/`-`/`_`, and URL validity.
 */
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
  DEFAULT_ELICITATION_TIMEOUT_MS,
  DEFAULT_RECONNECT_CONFIG,
  DEFAULT_TOOL_CALL_TIMEOUT_MS,
  MAX_TIMER_DELAY_MS,
  type McpOAuthConfig,
  type ReconnectConfig,
  type StdioServerConfig as CoreStdioServerConfig,
  type StreamableHttpServerConfig as CoreStreamableHttpServerConfig,
} from '@insky2005/mcp-client-core'
import { assertTemplateSyntax, credentialRefsIn, templatedFields } from './templates.js'

export {
  DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
  DEFAULT_ELICITATION_TIMEOUT_MS,
  DEFAULT_RECONNECT_CONFIG,
  DEFAULT_TOOL_CALL_TIMEOUT_MS,
  MAX_TIMER_DELAY_MS,
}
export type { McpOAuthConfig, ReconnectConfig } from '@insky2005/mcp-client-core'

/** Valid `serverName`, matching the built-in MCP client's limit. */
export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/** DSH extension fields over the host-neutral core config. */
export interface StdioServerConfig extends CoreStdioServerConfig {
  /** Whether this server should connect at all; false pauses it without deleting its config. */
  enabled: boolean
  /** Raw MCP tool names excluded from registration on this server. */
  disabledTools: string[]
}

export interface StreamableHttpServerConfig extends CoreStreamableHttpServerConfig {
  enabled: boolean
  disabledTools: string[]
}

/** Configuration of one MCP server. */
export type ServerConfig = StdioServerConfig | StreamableHttpServerConfig

/** Plugin configuration. `servers` is keyed by `serverName`. */
export interface Config {
  servers: Record<string, ServerConfig>
}

const ReconnectSchema = z.object({
  enabled: z.boolean().default(DEFAULT_RECONNECT_CONFIG.enabled),
  initialDelayMs: z.number().default(DEFAULT_RECONNECT_CONFIG.initialDelayMs),
  maxDelayMs: z.number().default(DEFAULT_RECONNECT_CONFIG.maxDelayMs),
  maxAttempts: z.number().default(DEFAULT_RECONNECT_CONFIG.maxAttempts),
})

const OAuthSchema = z.object({
  clientId: z.string(),
  scope: z.string(),
  clientRegistration: z.union([z.const('auto'), z.const('cimd'), z.const('dcr')]),
  clientMetadataUrl: z.string(),
  requestTimeoutMs: z.number().default(10_000),
  authorizationTimeoutMs: z.number().default(600_000),
})

const StdioSchema = z.object({
  transport: z.const('stdio'),
  enabled: z.boolean().default(true),
  disabledTools: z.array(String).default([]),
  command: z.string().required(),
  args: z.array(String).default([]),
  env: z.dict(String).default({}),
  cwd: z.string(),
  reconnect: ReconnectSchema.default({ ...DEFAULT_RECONNECT_CONFIG }),
  toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
  elicitationTimeoutMs: z.number().default(DEFAULT_ELICITATION_TIMEOUT_MS),
  elicitationQuestionTimeoutMs: z.number().default(DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS),
}) as z<StdioServerConfig, StdioServerConfig>

const StreamableHttpSchema = z.object({
  transport: z.const('streamable-http'),
  enabled: z.boolean().default(true),
  disabledTools: z.array(String).default([]),
  url: z.string().required(),
  headers: z.dict(String).default({}),
  oauth: z.union([z.const(undefined), OAuthSchema]),
  reconnect: ReconnectSchema.default({ ...DEFAULT_RECONNECT_CONFIG }),
  toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
  elicitationTimeoutMs: z.number().default(DEFAULT_ELICITATION_TIMEOUT_MS),
  elicitationQuestionTimeoutMs: z.number().default(DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS),
}) as z<StreamableHttpServerConfig, StreamableHttpServerConfig>

const ConfigSchema = z.object({
  servers: z.dict(z.union([StdioSchema, StreamableHttpSchema])).default({}),
}) as z<Config, Config>

const TOP_LEVEL_KEYS = new Set(['servers'])
const STDIO_KEYS = new Set(['transport', 'enabled', 'disabledTools', 'command', 'args', 'env', 'cwd', 'reconnect', 'toolCallTimeoutMs', 'elicitationTimeoutMs', 'elicitationQuestionTimeoutMs'])
const STREAMABLE_HTTP_KEYS = new Set(['transport', 'enabled', 'disabledTools', 'url', 'headers', 'oauth', 'reconnect', 'toolCallTimeoutMs', 'elicitationTimeoutMs', 'elicitationQuestionTimeoutMs'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(message: string, path: Array<string | number>): never {
  throw new z.ValidationError(message, { path })
}

function rejectUnknownKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, path: Array<string | number>, label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(`unknown ${label} field "${key}"`, [...path, key])
  }
}

/**
 * Apply the cross-field rules that the Schemastery shape cannot express.
 * Exported for direct tests of the validation layer.
 */
export function validateConfigShape(input: Config): Config {
  if (!isRecord(input)) fail('config must be an object', [])

  const raw = input as unknown as Record<string, unknown>
  rejectUnknownKeys(raw, TOP_LEVEL_KEYS, [], 'config')

  const servers = input.servers
  // The second callback invocation receives the raw adapted input before
  // Schemastery's default fills in `servers: {}`. Missing means default.
  if (servers === undefined) return input
  if (!isRecord(servers)) fail('"servers" must be a map of serverName to server config', ['servers'])

  const canonicalNames = new Map<string, string>()

  for (const [serverName, server] of Object.entries(servers)) {
    const path = ['servers', serverName]

    if (!SERVER_NAME_PATTERN.test(serverName)) {
      fail(`serverName "${serverName}" must match ${SERVER_NAME_PATTERN.source}`, path)
    }

    // A future credential/environment reference must never be able to refer
    // to two differently-spelled entries. Treat case, "-" and "_" alike.
    const canonical = serverName.toLowerCase().replace(/[-_]/g, '')
    const previous = canonicalNames.get(canonical)
    if (previous !== undefined) {
      fail(`serverName "${serverName}" conflicts with "${previous}": names may not differ only by case, "-" or "_"`, path)
    }
    canonicalNames.set(canonical, serverName)

    if (!isRecord(server)) fail(`server "${serverName}" must be an object`, path)

    rejectUnknownKeys(server as Record<string, unknown>, server.transport === 'stdio' ? STDIO_KEYS : STREAMABLE_HTTP_KEYS, path, 'server')

    if (server.enabled !== undefined && typeof server.enabled !== 'boolean') {
      fail(`server "${serverName}": "enabled" must be a boolean`, [...path, 'enabled'])
    }

    if (server.disabledTools !== undefined) {
      if (!Array.isArray(server.disabledTools)) {
        fail(`server "${serverName}": "disabledTools" must be an array of tool names`, [...path, 'disabledTools'])
      }
      const seen = new Set<string>()
      for (const [index, rawName] of (server.disabledTools as unknown[]).entries()) {
        if (typeof rawName !== 'string' || rawName === '') {
          fail(`server "${serverName}": "disabledTools[${index}]" must be a non-empty string`, [...path, 'disabledTools', index])
        }
        if (seen.has(rawName)) {
          fail(`server "${serverName}": "disabledTools" contains duplicate tool name "${rawName}"`, [...path, 'disabledTools', index])
        }
        seen.add(rawName)
      }
    }

    if (server.reconnect !== undefined) {
      const reconnect = server.reconnect as unknown
      if (!isRecord(reconnect)) fail(`server "${serverName}": "reconnect" must be an object`, [...path, 'reconnect'])
      rejectUnknownKeys(reconnect, new Set(['enabled', 'initialDelayMs', 'maxDelayMs', 'maxAttempts']), [...path, 'reconnect'], 'reconnect')
      if (reconnect.enabled !== undefined && typeof reconnect.enabled !== 'boolean') {
        fail(`server "${serverName}": "reconnect.enabled" must be a boolean`, [...path, 'reconnect', 'enabled'])
      }
      for (const field of ['initialDelayMs', 'maxDelayMs'] as const) {
        const value = reconnect[field]
        if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_DELAY_MS)) {
          fail(`server "${serverName}": "reconnect.${field}" must be a positive integer no greater than ${MAX_TIMER_DELAY_MS}`, [...path, 'reconnect', field])
        }
      }
      if (typeof reconnect.initialDelayMs === 'number' && typeof reconnect.maxDelayMs === 'number'
        && reconnect.initialDelayMs > reconnect.maxDelayMs) {
        fail(`server "${serverName}": "reconnect.initialDelayMs" must be less than or equal to "reconnect.maxDelayMs"`, [...path, 'reconnect', 'initialDelayMs'])
      }
      const attempts = reconnect.maxAttempts
      if (attempts !== undefined && (typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 1)) {
        fail(`server "${serverName}": "reconnect.maxAttempts" must be a positive integer`, [...path, 'reconnect', 'maxAttempts'])
      }
    }

    if (server.transport === 'streamable-http') {
      if (server.oauth !== undefined) {
        const oauth = server.oauth as unknown
        if (!isRecord(oauth)) fail(`server "${serverName}": "oauth" must be an object`, [...path, 'oauth'])
        rejectUnknownKeys(oauth, new Set([
          'clientId', 'scope', 'clientRegistration', 'clientMetadataUrl',
          'requestTimeoutMs', 'authorizationTimeoutMs',
        ]), [...path, 'oauth'], 'oauth')
        if (oauth.clientId !== undefined && (typeof oauth.clientId !== 'string' || oauth.clientId.trim() === '')) {
          fail(`server "${serverName}": "oauth.clientId" must be a non-empty string`, [...path, 'oauth', 'clientId'])
        }
        if (oauth.scope !== undefined && typeof oauth.scope !== 'string') {
          fail(`server "${serverName}": "oauth.scope" must be a string`, [...path, 'oauth', 'scope'])
        }
        if (oauth.clientRegistration !== undefined
          && oauth.clientRegistration !== 'auto' && oauth.clientRegistration !== 'cimd' && oauth.clientRegistration !== 'dcr') {
          fail(`server "${serverName}": "oauth.clientRegistration" must be "auto", "cimd", or "dcr"`, [...path, 'oauth', 'clientRegistration'])
        }
        if (oauth.clientMetadataUrl !== undefined) {
          if (typeof oauth.clientMetadataUrl !== 'string') {
            fail(`server "${serverName}": "oauth.clientMetadataUrl" must be a string`, [...path, 'oauth', 'clientMetadataUrl'])
          }
          let valid = false
          try {
            const url = new URL(oauth.clientMetadataUrl)
            valid = url.protocol === 'https:' && url.pathname !== '' && url.pathname !== '/'
          } catch {
            valid = false
          }
          if (!valid) {
            fail(`server "${serverName}": "oauth.clientMetadataUrl" must be an absolute https URL with a non-root path`, [...path, 'oauth', 'clientMetadataUrl'])
          }
        }
        if (oauth.clientRegistration === 'cimd' && oauth.clientMetadataUrl === undefined) {
          fail(`server "${serverName}": "oauth.clientRegistration"="cimd" requires "oauth.clientMetadataUrl"`, [...path, 'oauth', 'clientMetadataUrl'])
        }
        for (const field of ['requestTimeoutMs', 'authorizationTimeoutMs'] as const) {
          const value = oauth[field]
          if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_DELAY_MS)) {
            fail(`server "${serverName}": "oauth.${field}" must be a positive integer no greater than ${MAX_TIMER_DELAY_MS}`, [...path, 'oauth', field])
          }
        }
        if (Object.keys((server.headers ?? {}) as Record<string, string>).some(key => key.toLowerCase() === 'authorization')) {
          fail(`server "${serverName}": "oauth" cannot be combined with an Authorization header`, [...path, 'headers'])
        }
      }

      // A URL containing credential templates is validated again after expansion at connect time.
      if (credentialRefsIn(server.url).length === 0) {
        let url: URL
        try {
          url = new URL(server.url)
        } catch {
          fail(`server "${serverName}": "url" must be a valid absolute URL`, [...path, 'url'])
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          fail(`server "${serverName}": "url" must use http or https`, [...path, 'url'])
        }
      }
    }

    for (const [value, field] of templatedFields(server)) {
      try {
        assertTemplateSyntax(value, `mcp-client(${serverName}).${field}`)
      } catch (error) {
        fail((error as Error).message, [...path, field])
      }
    }

    // The transform callback runs once on the defaulted value and once on
    // the raw adapted input (which legitimately omits defaulted fields).
    for (const field of ['toolCallTimeoutMs', 'elicitationTimeoutMs', 'elicitationQuestionTimeoutMs'] as const) {
      const timeout = server[field]
      if (timeout !== undefined && (!Number.isFinite(timeout) || !Number.isSafeInteger(timeout) || timeout <= 0)) {
        fail(`server "${serverName}": "${field}" must be a positive integer`, [...path, field])
      }
    }
  }

  return input
}

/** Validated, defaulted plugin config; also the `Config` schema Cordis consumes. */
export const Config = z.transform(ConfigSchema, (config) => validateConfigShape(config)) as z<Config, Config>

export type ConfigInput = Config
