/**
 * Neutral, fully-defaulted configuration consumed by the MCP client core.
 * Host-specific configuration schemas map into these types.
 */
/** Largest delay Node's timers accept without overflowing to 1 ms. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;
export const DEFAULT_RECONNECT_CONFIG = Object.freeze({
    enabled: true,
    initialDelayMs: 500,
    maxDelayMs: 30_000,
    maxAttempts: 10,
});
export const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60_000;
export const DEFAULT_ELICITATION_TIMEOUT_MS = 300_000;
export const DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS = 60_000;
