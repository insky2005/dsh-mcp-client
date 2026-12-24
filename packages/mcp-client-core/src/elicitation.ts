/** Host-neutral MCP elicitation timeout policy. */
import {
  DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
  DEFAULT_ELICITATION_TIMEOUT_MS,
  MAX_TIMER_DELAY_MS,
} from './config.js'

/** Timeout policy for one elicitation question batch. */
export interface ElicitationTimeouts {
  /** Lower bound for the whole question batch. */
  minimumMs: number
  /** Per-question allowance; the batch budget grows with question count. */
  perQuestionMs: number
}

export const DEFAULT_ELICITATION_TIMEOUTS: ElicitationTimeouts = {
  minimumMs: DEFAULT_ELICITATION_TIMEOUT_MS,
  perQuestionMs: DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
}

/** `max(minimumMs, questionCount * perQuestionMs)`, clamped to the timer ceiling. */
export function elicitationTimeoutFor(questionCount: number, timeouts: ElicitationTimeouts): number {
  return Math.min(Math.max(timeouts.minimumMs, questionCount * timeouts.perQuestionMs), MAX_TIMER_DELAY_MS)
}
