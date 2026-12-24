/** Bounded exponential reconnect delay for attempt 1, 2, ... (milliseconds). */
import type { ReconnectConfig } from './config.js'

export function reconnectDelayMs(attempt: number, policy: ReconnectConfig): number {
  return Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** (attempt - 1))
}
