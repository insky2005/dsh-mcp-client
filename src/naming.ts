/**
 * Model-facing tool naming. Kept deliberately local (not imported from the
 * built-in MCP client's internals) while staying byte-compatible with its
 * `mcp__<serverName>__<rawName>` scheme.
 */
import { createHash } from 'node:crypto'

/**
 * Build the DSH tool name for an upstream MCP tool.
 *
 * A legal name of at most 64 characters is used as-is. Anything that needs
 * normalization, or is too long, is truncated to 51 characters and suffixed
 * with a 12-hex-character digest of `(serverName, rawName)`.
 */
export function publicToolName(serverName: string, rawName: string): string {
  const joined = `mcp__${serverName}__${rawName}`
  const normalized = joined.replace(/[^A-Za-z0-9_-]/g, '_')
  if (normalized === joined && normalized.length <= 64) return normalized
  const hash = createHash('sha256').update(`${serverName}\0${rawName}`).digest('hex').slice(0, 12)
  return `${normalized.slice(0, 51)}_${hash}`
}
