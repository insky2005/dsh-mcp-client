/** Timeout policy for one elicitation question batch. */
export interface ElicitationTimeouts {
    /** Lower bound for the whole question batch. */
    minimumMs: number;
    /** Per-question allowance; the batch budget grows with question count. */
    perQuestionMs: number;
}
export declare const DEFAULT_ELICITATION_TIMEOUTS: ElicitationTimeouts;
/** `max(minimumMs, questionCount * perQuestionMs)`, clamped to the timer ceiling. */
export declare function elicitationTimeoutFor(questionCount: number, timeouts: ElicitationTimeouts): number;
