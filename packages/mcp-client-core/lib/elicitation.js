/** Host-neutral MCP elicitation timeout policy. */
import { DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS, DEFAULT_ELICITATION_TIMEOUT_MS, MAX_TIMER_DELAY_MS, } from './config.js';
export const DEFAULT_ELICITATION_TIMEOUTS = {
    minimumMs: DEFAULT_ELICITATION_TIMEOUT_MS,
    perQuestionMs: DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
};
/** `max(minimumMs, questionCount * perQuestionMs)`, clamped to the timer ceiling. */
export function elicitationTimeoutFor(questionCount, timeouts) {
    return Math.min(Math.max(timeouts.minimumMs, questionCount * timeouts.perQuestionMs), MAX_TIMER_DELAY_MS);
}
