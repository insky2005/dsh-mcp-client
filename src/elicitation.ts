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
import type { ElicitRequest, ElicitResult } from '@modelcontextprotocol/client'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionAnswerItem,
  AskUserQuestionItem,
  AskUserQuestionOption,
} from '@deepseek-ai/dsh-user-questions'
import { DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS, DEFAULT_ELICITATION_TIMEOUT_MS } from './config.js'
import { openExternalUrl } from './url-open.js'
import type { UrlConsentLink } from './url-consent.js'

/** The slice of DSH's user-questions service this module needs. */
export interface ElicitationQuestioner {
  ask(request: {
    questions: AskUserQuestionItem[]
    agent?: Agent
    signal: AbortSignal
    timeoutMs?: number
  }): Promise<AskUserQuestionAnswer>
}

/** Timeout policy for one elicitation question batch. */
export interface ElicitationTimeouts {
  /** Lower bound for the whole question batch. */
  minimumMs: number
  /** Per-question allowance; the batch budget grows with question count. */
  perQuestionMs: number
}

const DEFAULT_ELICITATION_TIMEOUTS: ElicitationTimeouts = {
  minimumMs: DEFAULT_ELICITATION_TIMEOUT_MS,
  perQuestionMs: DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
}

/** Platform maximum for a single timer; Node clamps larger values to 1 ms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Per-request state and host actions supplied by the connection owner. */
export interface ElicitationAnswerOptions {
  timeouts?: ElicitationTimeouts
  /** URLs the user already approved during this top-level MCP request. */
  acceptedUrls?: Set<string>
  /** Host browser opener; overridable for tests. */
  openUrl?: (url: string) => Promise<void>
  /** Mints a one-time DSH web link whose click is the consent answer. */
  createUrlConsentLink?: (targetUrl: string) => UrlConsentLink
  /** MCP server name used in the URL-mode question header. */
  serverName?: string
  /** Wait for the legacy 2025 completion notification of a URL elicitation. */
  waitForElicitationComplete?: (elicitationId: string) => Promise<void>
  /** Cancel the top-level MCP request that the waiting prompt belongs to. */
  cancelRequest?: () => void
  /** Aborts when that top-level request settles (success, failure or cancel). */
  requestSettled?: AbortSignal
}

/**
 * Elicitation budget: `max(minimumMs, questionCount * perQuestionMs)`.
 * Clamped to the platform timer ceiling.
 */
export function elicitationTimeoutFor(questionCount: number, timeouts: ElicitationTimeouts): number {
  return Math.min(
    Math.max(timeouts.minimumMs, questionCount * timeouts.perQuestionMs),
    MAX_TIMER_DELAY_MS,
  )
}

interface SchemaProperty {
  type?: string
  title?: string
  description?: string
  enum?: string[]
  enumNames?: string[]
  oneOf?: Array<{ const: string; title?: string }>
  items?: {
    enum?: string[]
    anyOf?: Array<{ const: string; title?: string }>
  }
  default?: unknown
}

interface RequestedSchema {
  properties?: Record<string, SchemaProperty>
  required?: string[]
}

type AnswerValue = string | number | boolean | string[]

interface ValuePlan {
  key: string
  required: boolean
  kind: 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'array'
  labelToValue?: Map<string, string | boolean>
  allowedValues?: Array<string | boolean>
  question: AskUserQuestionItem
}

function choiceOptions(enumValues: string[], enumNames?: string[]): {
  options: AskUserQuestionOption[]
  labelToValue: Map<string, string>
  allowedValues: string[]
} {
  const options: AskUserQuestionOption[] = []
  const labelToValue = new Map<string, string>()
  enumValues.forEach((value, index) => {
    const label = enumNames?.[index] ?? value
    options.push({ label })
    labelToValue.set(label, value)
    // Also accept the raw value when the user types it as custom text.
    if (!labelToValue.has(value)) labelToValue.set(value, value)
  })
  return { options, labelToValue, allowedValues: enumValues }
}

function oneOfChoices(items: Array<{ const: string; title?: string }>): {
  options: AskUserQuestionOption[]
  labelToValue: Map<string, string>
  allowedValues: string[]
} {
  return choiceOptions(items.map(item => item.const), items.map(item => item.title ?? item.const))
}

function buildPlan(key: string, property: SchemaProperty, required: boolean, message: string): ValuePlan {
  const title = property.title ?? key
  const detail = [
    property.description,
    property.default === undefined ? undefined : `Default: ${JSON.stringify(property.default)}`,
  ].filter((line): line is string => line !== undefined).join('\n')

  const question: AskUserQuestionItem = {
    id: key,
    question: `${message}\n\n${title}${required ? '' : ' (optional)'}`,
    ...detail.length === 0 ? {} : { detail },
  }

  if (property.type === 'boolean') {
    return {
      key,
      required,
      kind: 'boolean',
      allowedValues: [true, false],
      labelToValue: new Map<string, string | boolean>([['Yes', true], ['No', false]]),
      question: { ...question, options: [{ label: 'Yes' }, { label: 'No' }] },
    }
  }

  if (property.type === 'array' && property.items !== undefined) {
    if (property.items.enum !== undefined) {
      const choices = choiceOptions(property.items.enum)
      return {
        key,
        required,
        kind: 'array',
        allowedValues: choices.allowedValues,
        labelToValue: choices.labelToValue,
        question: { ...question, options: choices.options, multiSelect: true },
      }
    }
    if (property.items.anyOf !== undefined) {
      const choices = oneOfChoices(property.items.anyOf)
      return {
        key,
        required,
        kind: 'array',
        allowedValues: choices.allowedValues,
        labelToValue: choices.labelToValue,
        question: { ...question, options: choices.options, multiSelect: true },
      }
    }
  }

  if (property.enum !== undefined) {
    const choices = choiceOptions(property.enum, property.enumNames)
    return {
      key,
      required,
      kind: 'enum',
      allowedValues: choices.allowedValues,
      labelToValue: choices.labelToValue,
      question: { ...question, options: choices.options },
    }
  }

  if (property.oneOf !== undefined) {
    const choices = oneOfChoices(property.oneOf)
    return {
      key,
      required,
      kind: 'enum',
      allowedValues: choices.allowedValues,
      labelToValue: choices.labelToValue,
      question: { ...question, options: choices.options },
    }
  }

  if (property.type === 'number' || property.type === 'integer') {
    return { key, required, kind: property.type, question }
  }

  return { key, required, kind: 'string', question }
}

function invalidAnswer(plan: ValuePlan, detail: string): never {
  throw new Error(`Invalid elicitation answer for field ${JSON.stringify(plan.key)}: ${detail}`)
}

function convertAnswer(plan: ValuePlan, answer: AskUserQuestionAnswerItem | undefined): AnswerValue | undefined {
  const selected = answer?.selected ?? []
  const custom = answer?.custom?.trim() ?? ''
  const hasCustom = custom.length > 0

  switch (plan.kind) {
    case 'string':
      return hasCustom ? custom : selected[0]

    case 'number':
    case 'integer': {
      const raw = hasCustom ? custom : selected[0]
      if (raw === undefined || raw.length === 0) return undefined
      const value = Number(raw)
      if (!Number.isFinite(value)) invalidAnswer(plan, `expected a ${plan.kind}`)
      if (plan.kind === 'integer' && !Number.isInteger(value)) invalidAnswer(plan, 'expected an integer')
      return value
    }

    case 'boolean': {
      if (hasCustom) {
        const normalized = custom.toLowerCase()
        if (['true', 'yes', 'y', '1'].includes(normalized)) return true
        if (['false', 'no', 'n', '0'].includes(normalized)) return false
        invalidAnswer(plan, 'expected yes/no')
      }
      if (selected.length !== 1) return undefined
      const value = plan.labelToValue?.get(selected[0]!) ?? plan.allowedValues?.find(allowed => String(allowed) === selected[0])
      if (typeof value !== 'boolean') invalidAnswer(plan, 'expected yes/no')
      return value
    }

    case 'enum': {
      const raw = hasCustom ? custom : selected[0]
      if (raw === undefined || raw.length === 0) return undefined
      const value = plan.labelToValue?.get(raw)
        ?? plan.allowedValues?.find(allowed => allowed === raw)
      if (value === undefined) invalidAnswer(plan, 'choose one of the offered options')
      return value
    }

    case 'array': {
      const values: string[] = []
      for (const label of selected) {
        const value = plan.labelToValue?.get(label) ?? plan.allowedValues?.find(allowed => allowed === label)
        if (typeof value !== 'string') invalidAnswer(plan, 'choose only offered options')
        values.push(value)
      }
      if (hasCustom) {
        for (const part of custom.split(',').map(part => part.trim()).filter(Boolean)) {
          const value = plan.labelToValue?.get(part) ?? plan.allowedValues?.find(allowed => allowed === part)
          if (typeof value !== 'string') invalidAnswer(plan, `unknown option ${JSON.stringify(part)}`)
          values.push(value)
        }
      }
      if (values.length === 0) return undefined
      return [...new Set(values)]
    }
  }
}

function isAnswered(answer: AskUserQuestionAnswerItem | undefined): boolean {
  return answer !== undefined
    && ((answer.selected?.length ?? 0) > 0 || (answer.custom?.trim().length ?? 0) > 0)
}

/** A user-questions confirmation used only when an elicitation schema has no fields. */
async function askEmptySchema(
  message: string,
  questioner: ElicitationQuestioner,
  signal: AbortSignal,
  agent: Agent | undefined,
  timeoutMs: number,
): Promise<ElicitResult> {
  const id = 'mcp-elicitation-confirm'
  const answer = await questioner.ask({
    questions: [{
      id,
      question: message,
      options: [{ label: 'Accept' }, { label: 'Decline' }],
    }],
    ...agent === undefined ? {} : { agent },
    signal,
    timeoutMs,
  })
  const chosen = answer.answers.find(item => item.id === id)
  return chosen?.selected.includes('Accept') === true
    ? { action: 'accept', content: {} }
    : { action: 'decline' }
}

/**
 * After a legacy 2025 URL consent, show Claude-style waiting UI while the
 * server completes its out-of-band flow. The original elicitation response
 * (accept) has already been sent; this panel is a background helper whose
 * completion notification closes it. If the notification never arrives the
 * user can still Reopen URL or Skip confirmation.
 */
function startLegacyUrlWaiting(
  elicitationId: string,
  message: string,
  url: URL,
  questioner: ElicitationQuestioner,
  signal: AbortSignal,
  agent: Agent | undefined,
  timeoutMs: number,
  serverName: string | undefined,
  openUrl: (url: string) => Promise<void>,
  waitForElicitationComplete: (id: string) => Promise<void>,
  cancelRequest: (() => void) | undefined,
  requestSettled: AbortSignal | undefined,
): void {
  const completed = waitForElicitationComplete(elicitationId)
  const requestHasSettled = (): boolean => requestSettled?.aborted === true
  const question: AskUserQuestionItem = {
    id: 'mcp-elicitation-url-waiting',
    header: serverName === undefined
      ? 'MCP server — waiting for completion'
      : `MCP server “${serverName}” — waiting for completion`,
    question: message,
    detail: `[${url.href}](<${url.href}>)\n\nWaiting for the server to confirm completion…`,
    options: [{ label: 'Reopen URL' }, { label: 'Cancel tool call' }],
  }

  void (async () => {
    try {
      while (true) {
        if (requestHasSettled()) return
        const questionAbort = new AbortController()
        const prompt = questioner.ask({
          questions: [question],
          ...agent === undefined ? {} : { agent },
          signal: AbortSignal.any([
            signal,
            questionAbort.signal,
            ...requestSettled === undefined ? [] : [requestSettled],
          ]),
          timeoutMs,
        })
        let outcome: { kind: 'answer'; value: AskUserQuestionAnswer } | { kind: 'complete' }
        try {
          outcome = await Promise.race([
            prompt.then(value => ({ kind: 'answer' as const, value })),
            completed.then(() => ({ kind: 'complete' as const })),
          ])
        } catch {
          // If the original request settled, the prompt closes on its own;
          // there is nothing left to cancel. Otherwise closing the waiting
          // panel is a cancellation of the original MCP call, not just a
          // hidden dialog.
          if (!requestHasSettled()) cancelRequest?.()
          return
        }
        if (outcome.kind === 'complete') {
          questionAbort.abort(new Error('URL elicitation completed'))
          void prompt.catch(() => undefined)
          return
        }
        const chosen = outcome.value.answers.find(item => item.id === question.id)
        if (chosen?.selected.includes('Reopen URL') !== true) {
          cancelRequest?.()
          return
        }
        await openUrl(url.href)
      }
    } catch {
      // Best-effort waiting UI: timeout, abort or a questioner failure never
      // changes the already-sent accept; the server's response owns the rest.
    }
  })()
}

/**
 * URL-mode elicitation: show the server's message, the target domain and URL.
 * The user can consent either by clicking a one-time DSH consent link (which
 * records the answer and redirects to the target) or by choosing Accept
 * (which opens the default browser). Both paths return `accept` only after an
 * explicit user action.
 */
async function askUrlElicitation(
  message: string,
  rawUrl: string,
  questioner: ElicitationQuestioner,
  signal: AbortSignal,
  agent: Agent | undefined,
  timeoutMs: number,
  acceptedUrls: Set<string> | undefined,
  openUrl: (url: string) => Promise<void>,
  createUrlConsentLink: ((targetUrl: string) => UrlConsentLink) | undefined,
  serverName: string | undefined,
  elicitationId: string | undefined,
  waitForElicitationComplete: ((elicitationId: string) => Promise<void>) | undefined,
  cancelRequest: (() => void) | undefined,
  requestSettled: AbortSignal | undefined,
): Promise<ElicitResult> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('URL elicitation requires a valid absolute URL')
  }
  if (url.protocol !== 'https:') {
    throw new Error(`URL elicitation requires an https URL (got ${JSON.stringify(url.protocol)})`)
  }
  // A 2026-07-28 server may re-issue the same URL request while the user is
  // still completing the out-of-band flow. Consent from this top-level call
  // covers those retries, so do not ask (or open the browser) again.
  if (acceptedUrls?.has(url.href) === true) return { action: 'accept' }

  const id = 'mcp-elicitation-url'
  const acceptLabel = 'Accept'
  const consentLink = createUrlConsentLink?.(url.href)
  const urlLine = consentLink === undefined
    ? `\`${url.href}\``
    : `[${url.href}](<${consentLink.url}>)`
  const header = serverName === undefined
    ? 'MCP server wants to open a URL'
    : `MCP server “${serverName}” wants to open a URL`
  const accepted = (): ElicitResult => {
    acceptedUrls?.add(url.href)
    if (elicitationId !== undefined && waitForElicitationComplete !== undefined) {
      startLegacyUrlWaiting(
        elicitationId, message, url, questioner, signal, agent, timeoutMs, serverName,
        openUrl, waitForElicitationComplete, cancelRequest, requestSettled,
      )
    }
    return { action: 'accept' }
  }

  const questionAbort = new AbortController()
  const questionSignal = AbortSignal.any([signal, questionAbort.signal])
  const prompt = questioner.ask({
    questions: [{
      id,
      header,
      question: message,
      detail: urlLine,
      options: [
        { label: acceptLabel, description: 'Open this URL in your default browser.' },
        { label: 'Decline' },
      ],
    }],
    ...agent === undefined ? {} : { agent },
    signal: questionSignal,
    timeoutMs,
  })

  let answer: AskUserQuestionAnswer
  try {
    if (consentLink === undefined) {
      answer = await prompt
    } else {
      const outcome = await Promise.race([
        prompt.then(value => ({ kind: 'answer' as const, value })),
        consentLink.clicked.then(() => ({ kind: 'clicked' as const })),
      ])
      if (outcome.kind === 'clicked') {
        // The route has consumed the token and redirected the browser. Close
        // the obsolete question panel without aborting the MCP request.
        questionAbort.abort(new Error('URL consent was given through the link'))
        void prompt.catch(() => undefined)
        return accepted()
      }
      answer = outcome.value
    }
  } finally {
    consentLink?.dispose()
  }

  const chosen = answer.answers.find(item => item.id === id)
  if (chosen?.selected.includes(acceptLabel) !== true) return { action: 'decline' }

  await openUrl(url.href)
  return accepted()
}

/**
 * Convert one MCP elicitation request into a userQuestions flow and back into
 * an MCP ElicitResult. Throws when the answer cannot be converted (for
 * example a non-numeric answer to an integer field) or the question is
 * aborted; both fail the original MCP request.
 */
export async function answerElicitation(
  request: ElicitRequest,
  signal: AbortSignal,
  questioner: ElicitationQuestioner,
  agent?: Agent,
  options: ElicitationAnswerOptions = {},
): Promise<ElicitResult> {
  const timeouts = options.timeouts ?? DEFAULT_ELICITATION_TIMEOUTS
  const params = request.params
  if (params.mode === 'url') {
    const elicitationId = 'elicitationId' in params ? params.elicitationId : undefined
    return await askUrlElicitation(
      params.message, params.url, questioner, signal, agent,
      elicitationTimeoutFor(1, timeouts), options.acceptedUrls, options.openUrl ?? openExternalUrl,
      options.createUrlConsentLink, options.serverName, elicitationId, options.waitForElicitationComplete,
      options.cancelRequest, options.requestSettled,
    )
  }
  if (params.mode !== undefined && params.mode !== 'form') {
    return { action: 'decline' }
  }

  const schema = params.requestedSchema as unknown as RequestedSchema
  const properties = schema.properties ?? {}
  const required = new Set(schema.required ?? [])
  const plans = Object.entries(properties).map(([key, property]) =>
    buildPlan(key, property, required.has(key), params.message))

  if (plans.length === 0) {
    return await askEmptySchema(
      params.message, questioner, signal, agent, elicitationTimeoutFor(1, timeouts),
    )
  }

  const answer = await questioner.ask({
    questions: plans.map(plan => plan.question),
    ...agent === undefined ? {} : { agent },
    signal,
    timeoutMs: elicitationTimeoutFor(plans.length, timeouts),
  })
  const byId = new Map(answer.answers.map(item => [item.id, item]))

  const content: Record<string, AnswerValue> = {}
  for (const plan of plans) {
    const item = byId.get(plan.key)
    if (!isAnswered(item)) {
      if (plan.required) return { action: 'decline' }
      continue
    }
    const value = convertAnswer(plan, item)
    if (value === undefined) {
      if (plan.required) return { action: 'decline' }
      continue
    }
    content[plan.key] = value
  }

  return { action: 'accept', content }
}
