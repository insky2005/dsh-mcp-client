/**
 * Neutral, fully-defaulted configuration consumed by the MCP client core.
 * Host-specific configuration schemas map into these types.
 */

/** Largest delay Node's timers accept without overflowing to 1 ms. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

export const DEFAULT_RECONNECT_CONFIG = Object.freeze({
  enabled: true,
  initialDelayMs: 500,
  maxDelayMs: 30_000,
  maxAttempts: 10,
})

export interface ReconnectConfig {
  enabled: boolean
  initialDelayMs: number
  maxDelayMs: number
  maxAttempts: number
}

export interface McpOAuthConfig {
  clientId?: string
  scope?: string
  requestTimeoutMs: number
  authorizationTimeoutMs: number
  /**
   * How to obtain a client_id when pre-registered `clientId` is not set.
   * `auto` (default) prefers CIMD when the authorization server advertises
   * support and `clientMetadataUrl` is supplied, then falls back to DCR.
   * `cimd` requires CIMD support; `dcr` always uses Dynamic Client Registration.
   */
  clientRegistration?: 'auto' | 'cimd' | 'dcr'
  /**
   * Host-provided URL of a Client ID Metadata Document (an HTTPS URL with a
   * non-root path). Core uses it as clientMetadataUrl; the host owns and
   * serves the document (including its matching redirect_uris).
   */
  clientMetadataUrl?: string
}

export const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60_000
export const DEFAULT_ELICITATION_TIMEOUT_MS = 300_000
export const DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS = 60_000

interface McpServerConfigBase {
  reconnect: ReconnectConfig
  toolCallTimeoutMs: number
  elicitationTimeoutMs: number
  elicitationQuestionTimeoutMs: number
}

export interface StdioServerConfig extends McpServerConfigBase {
  transport: 'stdio'
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
}

export interface StreamableHttpServerConfig extends McpServerConfigBase {
  transport: 'streamable-http'
  url: string
  headers: Record<string, string>
  oauth?: McpOAuthConfig
}

export type McpServerConfig = StdioServerConfig | StreamableHttpServerConfig

/** Snapshot supplied to core immediately before each connection attempt. */
export interface McpServerSnapshot {
  config: McpServerConfig
  /** Extra secret spellings that must be removed from diagnostics. */
  secrets?: readonly string[]
}

export interface SecretSink {
  remember(value: string | undefined): void
}

export type McpServerSpecProvider = (signal: AbortSignal, secrets: SecretSink) => Promise<McpServerSnapshot | McpServerConfig>
