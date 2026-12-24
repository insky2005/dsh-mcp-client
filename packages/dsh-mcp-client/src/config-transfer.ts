/**
 * Import/export helpers for the MCP Connector server list.
 *
 * The portable document shape is the common `.mcp.json` one: a top-level
 * `mcpServers` map whose entries use `type: "stdio" | "http"` with
 * `command` / `args` / `env` / `cwd` or `url` / `headers`. DSH-only settings
 * travel in an `x-dsh` object so the file remains readable by other clients
 * while staying lossless when imported back. Native `servers` documents
 * (including the VS Code `servers` shape) are accepted as inputs too.
 */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { Config } from './config.js'

export type ConfigTransferFormat = 'json' | 'yaml'
export type ConfigTransferFormatInput = ConfigTransferFormat | 'auto'
export type ConfigImportMode = 'replace' | 'merge'

export interface ConfigImportResult {
  /** Validated, defaulted server entries ready to become `config.servers`. */
  servers: Record<string, unknown>
  format: ConfigTransferFormat
  /** Non-fatal things skipped while reading a foreign (standard) mcp.json. */
  warnings: string[]
}

export interface ConfigExportResult {
  text: string
  filename: string
}

/** A configuration document that cannot be read as an MCP server list. */
export class ConfigTransferError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigTransferError'
  }
}

const DSH_EXTENSION_KEYS = [
  'enabled',
  'disabledTools',
  'reconnect',
  'toolCallTimeoutMs',
  'elicitationTimeoutMs',
  'elicitationQuestionTimeoutMs',
  'oauth',
] as const

const STDIO_KEYS = ['command', 'args', 'env', 'cwd', ...DSH_EXTENSION_KEYS] as const
const HTTP_KEYS = ['url', 'headers', ...DSH_EXTENSION_KEYS] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseDocument(text: string, format: ConfigTransferFormatInput): { value: unknown; format: ConfigTransferFormat } {
  const source = text.replace(/^\uFEFF/, '')
  if (source.trim() === '') throw new ConfigTransferError('The configuration text is empty.')
  if (format !== 'yaml') {
    try {
      return { value: JSON.parse(source) as unknown, format: 'json' }
    } catch (error) {
      if (format === 'json') throw new ConfigTransferError(`Invalid JSON: ${errorMessage(error)}`)
    }
  }
  try {
    return { value: parseYaml(source) as unknown, format: 'yaml' }
  } catch (error) {
    throw new ConfigTransferError(`Invalid YAML: ${errorMessage(error)}`)
  }
}

function transportOf(name: string, entry: Record<string, unknown>): 'stdio' | 'streamable-http' {
  const kind = entry.type ?? entry.transport
  if (kind === undefined) {
    if (entry.url !== undefined) return 'streamable-http'
    if (entry.command !== undefined) return 'stdio'
    throw new ConfigTransferError(`server "${name}": add "type": "stdio" or "http" (or the matching DSH transport).`)
  }
  if (typeof kind !== 'string') throw new ConfigTransferError(`server "${name}": "type" must be a string.`)
  if (kind === 'stdio') return 'stdio'
  if (kind === 'http' || kind === 'streamable-http' || kind === 'streamableHttp' || kind === 'streamable_http') return 'streamable-http'
  if (kind === 'sse') throw new ConfigTransferError(`server "${name}": the SSE transport is not supported; use stdio or streamable-http.`)
  throw new ConfigTransferError(`server "${name}": unsupported transport "${kind}" (use stdio or http/streamable-http).`)
}

function normalizeImportedEntry(
  name: string,
  entry: unknown,
  warnings: string[],
  preserveNative: boolean,
): unknown {
  if (!isRecord(entry)) return entry
  const source: Record<string, unknown> = { ...entry }
  const extension = source['x-dsh']
  if (extension !== undefined) {
    delete source['x-dsh']
    if (!isRecord(extension)) throw new ConfigTransferError(`server "${name}": "x-dsh" must be an object.`)
    Object.assign(source, extension)
  }
  if (preserveNative
    && entry.type === undefined
    && (entry.transport === 'stdio' || entry.transport === 'streamable-http')) {
    return source
  }
  const transport = transportOf(name, source)
  const allowed = transport === 'stdio' ? STDIO_KEYS : HTTP_KEYS
  const normalized: Record<string, unknown> = { transport }
  for (const key of allowed) {
    if (Object.hasOwn(source, key)) normalized[key] = source[key]
  }
  // Some hand-written mcp.json files use `disabled` beside the common fields.
  if (source.disabled !== undefined) {
    if (typeof source.disabled !== 'boolean') throw new ConfigTransferError(`server "${name}": "disabled" must be a boolean.`)
    if (normalized.enabled === undefined) normalized.enabled = !source.disabled
  }
  const known = new Set<string>(['type', 'transport', 'disabled', 'x-dsh', ...allowed])
  for (const key of new Set([...Object.keys(entry), ...Object.keys(source)])) {
    if (!known.has(key)) warnings.push(`server "${name}": ignored unknown field "${key}"`)
  }
  return normalized
}

function validateServers(servers: Record<string, unknown>): Record<string, unknown> {
  const result = (Config as unknown as {
    '~standard': { validate(value: unknown): { value?: unknown; issues?: Array<{ message: string }> } }
  })['~standard'].validate({ servers })
  if (result.issues !== undefined) {
    throw new ConfigTransferError(result.issues.map(issue => issue.message).join('\n'))
  }
  return (result.value as { servers: Record<string, unknown> }).servers
}

/** Parse a JSON/YAML config document and normalize it to this plugin's `config.servers` shape. */
export function parseConfigTransfer(text: string, format: ConfigTransferFormatInput = 'auto'): ConfigImportResult {
  const parsed = parseDocument(text, format)
  if (!isRecord(parsed.value)) {
    throw new ConfigTransferError('The configuration must be a JSON/YAML object.')
  }
  const hasMcpServers = Object.hasOwn(parsed.value, 'mcpServers')
  const hasServers = Object.hasOwn(parsed.value, 'servers')
  if (hasMcpServers === hasServers) {
    throw new ConfigTransferError('The configuration must contain exactly one of "mcpServers" or "servers".')
  }
  const raw = parsed.value[hasMcpServers ? 'mcpServers' : 'servers']
  if (!isRecord(raw)) throw new ConfigTransferError('"mcpServers" / "servers" must be an object keyed by server name.')
  const warnings: string[] = []
  const converted: Record<string, unknown> = {}
  const nativeRoot = hasServers === true
  for (const [name, entry] of Object.entries(raw)) {
    converted[name] = normalizeImportedEntry(name, entry, warnings, nativeRoot)
  }
  return { servers: validateServers(converted), format: parsed.format, warnings }
}

function toStandardEntry(server: Record<string, unknown>): Record<string, unknown> {
  const standard: Record<string, unknown> = {}
  if (server.transport === 'streamable-http') {
    standard.type = 'http'
    for (const key of ['url', 'headers'] as const) if (server[key] !== undefined) standard[key] = server[key]
  } else {
    standard.type = 'stdio'
    for (const key of ['command', 'args', 'env', 'cwd'] as const) if (server[key] !== undefined) standard[key] = server[key]
  }
  const extension: Record<string, unknown> = {}
  for (const key of DSH_EXTENSION_KEYS) {
    if (server[key] !== undefined) extension[key] = server[key]
  }
  if (Object.keys(extension).length > 0) standard['x-dsh'] = extension
  return standard
}

/** Export the server list as a portable mcp.json document or its YAML rendering. */
export function exportConfigTransfer(
  servers: Record<string, unknown>,
  format: ConfigTransferFormat,
): ConfigExportResult {
  const mcpServers: Record<string, unknown> = {}
  for (const name of Object.keys(servers).sort((left, right) => left.localeCompare(right))) {
    const server = servers[name]
    mcpServers[name] = isRecord(server) ? toStandardEntry(server) : server
  }
  const document = { mcpServers }
  const text = format === 'json'
    ? JSON.stringify(document, null, 2) + '\n'
    : stringifyYaml(document, { lineWidth: 0 })
  return { text, filename: format === 'json' ? 'mcp.json' : 'mcp.yaml' }
}

/** Validate an imported (possibly merged) server map against the plugin config schema. */
export function validateConfigServers(servers: Record<string, unknown>): Record<string, unknown> {
  return validateServers(servers)
}
