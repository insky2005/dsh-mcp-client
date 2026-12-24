/**
 * Map MCP elicitation requests onto DSH's user-questions service.
 *
 * MCP servers can ask for structured user input during a tool call (legacy
 * `elicitation/create` requests and 2026-07-28 `input_required` results). We
 * present the request's requestedSchema as DSH questions, wait for the user's
 * answer, and translate that answer back into an MCP ElicitResult.
 *
 * Nothing here approves an elicitation automatically: missing required
 * fields become a `decline` result, transport abort/timeout errors propagate
 * to fail the original request, and URL consent requires an explicit user
 * action (a one-time consent link or the Continue option).
 */
import type { ElicitRequest, ElicitResult } from '@modelcontextprotocol/client';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions';
import type { UrlConsentLink } from './url-consent.js';
/** The slice of DSH's user-questions service this module needs. */
export interface ElicitationQuestioner {
    ask(request: {
        questions: AskUserQuestionItem[];
        agent?: Agent;
        signal: AbortSignal;
        timeoutMs?: number;
    }): Promise<AskUserQuestionAnswer>;
}
/** Timeout policy for one elicitation question batch. */
export interface ElicitationTimeouts {
    /** Lower bound for the whole question batch. */
    minimumMs: number;
    /** Per-question allowance; the batch budget grows with question count. */
    perQuestionMs: number;
}
/** Per-request state and host actions supplied by the connection owner. */
export interface ElicitationAnswerOptions {
    timeouts?: ElicitationTimeouts;
    /** URLs the user already approved during this top-level MCP request. */
    acceptedUrls?: Set<string>;
    /** Host browser opener; overridable for tests. */
    openUrl?: (url: string) => Promise<void>;
    /** Mints a one-time DSH web link whose click is the consent answer. */
    createUrlConsentLink?: (targetUrl: string) => UrlConsentLink;
    /** MCP server name used in the URL-mode question header. */
    serverName?: string;
    /** Wait for the legacy 2025 completion notification of a URL elicitation. */
    waitForElicitationComplete?: (elicitationId: string) => Promise<void>;
    /** Cancel the top-level MCP request that the waiting prompt belongs to. */
    cancelRequest?: () => void;
    /** Aborts when that top-level request settles (success, failure or cancel). */
    requestSettled?: AbortSignal;
}
/**
 * Elicitation budget: `max(minimumMs, questionCount * perQuestionMs)`.
 * Clamped to the platform timer ceiling.
 */
export declare function elicitationTimeoutFor(questionCount: number, timeouts: ElicitationTimeouts): number;
/**
 * Convert one MCP elicitation request into a userQuestions flow and back into
 * an MCP ElicitResult. Throws when the answer cannot be converted (for
 * example a non-numeric answer to an integer field) or the question is
 * aborted; both fail the original MCP request.
 */
export declare function answerElicitation(request: ElicitRequest, signal: AbortSignal, questioner: ElicitationQuestioner, agent?: Agent, options?: ElicitationAnswerOptions): Promise<ElicitResult>;
