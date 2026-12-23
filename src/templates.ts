/**
 * `${credential:NAME}` expansion for MCP transport configuration.
 *
 * References are validated when the configuration is loaded, then resolved
 * afresh for every connection attempt through DSH's `ctx.credentials` seam.
 * Values are kept only for the lifetime of that connection and are redacted
 * from diagnostics, so a secret can never reach a status or error message.
 */
import type { ServerConfig } from './config.js'

const TOKEN = /\$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}/g
const TOKEN_EXACT = /^\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}$/
const SUSPECT = /\$\{[^}]*\}/g

/** A referenced credential has not been configured. */
export class MissingCredentialError extends Error {
  readonly code = 'MCP_CREDENTIAL_NOT_FOUND'
  constructor(message: string) {
    super(message)
    this.name = 'MissingCredentialError'
  }
}

/** Minimal credentials service surface used by template resolution. */
export interface CredentialResolver {
  resolve(ref: string): Promise<{ value: string } | undefined>
}

/** Extract well-formed credential references from a configured string. */
export function credentialRefsIn(value: string): string[] {
  return [...value.matchAll(TOKEN)].map(match => match[1] as string)
}

/** Reject `${...}` occurrences that are not exactly `${credential:NAME}`. */
export function assertTemplateSyntax(value: string, where: string): void {
  for (const occurrence of value.matchAll(SUSPECT)) {
    if (!TOKEN_EXACT.test(occurrence[0])) {
      throw new Error(`${where}: "${occurrence[0]}" is not a credential template — use \${credential:REF}`)
    }
  }
}

/** Every configurable string that may contain a credential template. */
export function templatedFields(config: ServerConfig): Array<[string, string]> {
  if (config.transport === 'stdio') {
    return [
      [config.command ?? '', 'command'],
      ...(config.args ?? []).map((value, index): [string, string] => [value, `args[${index}]`]),
      ...Object.entries(config.env ?? {}).map(([key, value]): [string, string] => [value, `env.${key}`]),
      ...config.cwd === undefined || config.cwd === '' ? [] : [[config.cwd, 'cwd'] as [string, string]],
    ]
  }
  return [
    [config.url ?? '', 'url'],
    ...Object.entries(config.headers ?? {}).map(([key, value]): [string, string] => [value, `headers.${key}`]),
  ]
}

/** Remembers resolved secrets and removes them from arbitrary diagnostic text. */
export class SecretRedactor {
  private readonly secrets = new Set<string>()

  /** Retain one secret and its URL-encoded spelling for redaction. */
  remember(value: string | undefined): string | undefined {
    if (value !== undefined && value !== '') {
      this.secrets.add(value)
      this.secrets.add(encodeURIComponent(value))
    }
    return value
  }

  /** Replace every remembered secret, longest first, with `[redacted]`. */
  redact(text: string): string {
    let out = text
    for (const secret of [...this.secrets].sort((a, b) => b.length - a.length)) {
      if (secret !== '') out = out.split(secret).join('[redacted]')
    }
    return out
  }
}

async function resolveString(
  value: string,
  where: string,
  load: (ref: string) => Promise<string | undefined>,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  assertTemplateSyntax(value, where)
  let out = ''
  let cursor = 0
  for (const match of value.matchAll(TOKEN)) {
    const ref = match[1] as string
    const resolved = await load(ref)
    signal.throwIfAborted()
    if (resolved === undefined) {
      throw new MissingCredentialError(
        `${where}: credential "${ref}" is not configured — set it through DSH credentials or remove \${credential:${ref}}`,
      )
    }
    out += value.slice(cursor, match.index) + resolved
    cursor = match.index + match[0].length
  }
  return out + value.slice(cursor)
}

/**
 * Resolve every template in one server config without mutating the configured
 * object. No credential service is required until a template is present.
 */
export async function resolveServerConfig(
  config: ServerConfig,
  serverName: string,
  credentials: CredentialResolver | undefined,
  redactor: SecretRedactor,
  signal: AbortSignal,
): Promise<ServerConfig> {
  const prefix = `mcp-client(${serverName})`
  // Validate every field first, including fields whose templates might not be
  // reached before an earlier lookup fails.
  for (const [value, field] of templatedFields(config)) assertTemplateSyntax(value, `${prefix}.${field}`)

  const cache = new Map<string, Promise<string | undefined>>()
  const load = (ref: string): Promise<string | undefined> => {
    let pending = cache.get(ref)
    if (pending === undefined) {
      pending = (async () => {
        if (credentials === undefined) {
          throw new MissingCredentialError(
            `${prefix}: credential "${ref}" requires DSH's credentials service, which is not mounted`,
          )
        }
        let resolved: { value: string } | undefined
        try {
          resolved = await credentials.resolve(ref)
        } catch (error) {
          throw new Error(`${prefix}: could not resolve credential "${ref}": ${redactor.redact(String((error as Error)?.message ?? error))}`)
        }
        return redactor.remember(resolved?.value)
      })()
      cache.set(ref, pending)
    }
    return pending
  }
  const resolve = (value: string, field: string): Promise<string> => resolveString(value, `${prefix}.${field}`, load, signal)

  if (config.transport === 'stdio') {
    const args: string[] = []
    for (const [index, value] of config.args.entries()) args.push(await resolve(value, `args[${index}]`))
    const envEntries: Array<[string, string]> = []
    for (const [key, value] of Object.entries(config.env)) envEntries.push([key, await resolve(value, `env.${key}`)])
    const cwd = config.cwd === undefined || config.cwd === '' ? config.cwd : await resolve(config.cwd, 'cwd')
    return {
      ...config,
      command: await resolve(config.command, 'command'),
      args,
      env: Object.fromEntries(envEntries),
      ...cwd === undefined ? {} : { cwd },
    }
  }

  const headerEntries: Array<[string, string]> = []
  for (const [key, value] of Object.entries(config.headers)) headerEntries.push([key, await resolve(value, `headers.${key}`)])
  return {
    ...config,
    url: await resolve(config.url, 'url'),
    headers: Object.fromEntries(headerEntries),
  }
}
