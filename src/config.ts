/**
 * Validation and defaults for the plugin's `config.servers` map.
 *
 * The Schemastery schema gives the loader proper field paths and defaults;
 * the final transform adds the cross-field rules Schemastery cannot express:
 * unknown keys, server-name collisions modulo case/`-`/`_`, and URL validity.
 */
import z from '@deepseek-ai/schemastery'

/** Valid `serverName`, matching the built-in MCP client's limit. */
export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/** Default timeout for one MCP request. */
export const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60_000

/** Minimum wall-clock budget for one elicitation question batch. */
export const DEFAULT_ELICITATION_TIMEOUT_MS = 300_000

/** Per-question allowance used to grow the elicitation budget for large forms. */
export const DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS = 60_000

/** One stdio server entry, after defaults are applied. */
export interface StdioServerConfig {
  transport: 'stdio'
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
  toolCallTimeoutMs: number
  elicitationTimeoutMs: number
  elicitationQuestionTimeoutMs: number
}

/** One Streamable HTTP server entry, after defaults are applied. */
export interface StreamableHttpServerConfig {
  transport: 'streamable-http'
  url: string
  headers: Record<string, string>
  toolCallTimeoutMs: number
  elicitationTimeoutMs: number
  elicitationQuestionTimeoutMs: number
}

/** Configuration of one MCP server. */
export type ServerConfig = StdioServerConfig | StreamableHttpServerConfig

/** Plugin configuration. `servers` is keyed by `serverName`. */
export interface Config {
  servers: Record<string, ServerConfig>
}

const StdioSchema = z.object({
  transport: z.const('stdio'),
  command: z.string().required(),
  args: z.array(String).default([]),
  env: z.dict(String).default({}),
  cwd: z.string(),
  toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
  elicitationTimeoutMs: z.number().default(DEFAULT_ELICITATION_TIMEOUT_MS),
  elicitationQuestionTimeoutMs: z.number().default(DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS),
}) as z<StdioServerConfig, StdioServerConfig>

const StreamableHttpSchema = z.object({
  transport: z.const('streamable-http'),
  url: z.string().required(),
  headers: z.dict(String).default({}),
  toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
  elicitationTimeoutMs: z.number().default(DEFAULT_ELICITATION_TIMEOUT_MS),
  elicitationQuestionTimeoutMs: z.number().default(DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS),
}) as z<StreamableHttpServerConfig, StreamableHttpServerConfig>

const ConfigSchema = z.object({
  servers: z.dict(z.union([StdioSchema, StreamableHttpSchema])).default({}),
}) as z<Config, Config>

const TOP_LEVEL_KEYS = new Set(['servers'])
const STDIO_KEYS = new Set(['transport', 'command', 'args', 'env', 'cwd', 'toolCallTimeoutMs', 'elicitationTimeoutMs', 'elicitationQuestionTimeoutMs'])
const STREAMABLE_HTTP_KEYS = new Set(['transport', 'url', 'headers', 'toolCallTimeoutMs', 'elicitationTimeoutMs', 'elicitationQuestionTimeoutMs'])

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

    if (server.transport === 'streamable-http') {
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
