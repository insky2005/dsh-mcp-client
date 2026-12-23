import { DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS, DEFAULT_ELICITATION_TIMEOUT_MS } from './config.js';
import { openExternalUrl } from './url-open.js';
const DEFAULT_ELICITATION_TIMEOUTS = {
    minimumMs: DEFAULT_ELICITATION_TIMEOUT_MS,
    perQuestionMs: DEFAULT_ELICITATION_QUESTION_TIMEOUT_MS,
};
/** Platform maximum for a single timer; Node clamps larger values to 1 ms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;
/**
 * Elicitation budget: `max(minimumMs, questionCount * perQuestionMs)`.
 * Clamped to the platform timer ceiling.
 */
export function elicitationTimeoutFor(questionCount, timeouts) {
    return Math.min(Math.max(timeouts.minimumMs, questionCount * timeouts.perQuestionMs), MAX_TIMER_DELAY_MS);
}
function choiceOptions(enumValues, enumNames) {
    const options = [];
    const labelToValue = new Map();
    enumValues.forEach((value, index) => {
        const label = enumNames?.[index] ?? value;
        options.push({ label });
        labelToValue.set(label, value);
        // Also accept the raw value when the user types it as custom text.
        if (!labelToValue.has(value))
            labelToValue.set(value, value);
    });
    return { options, labelToValue, allowedValues: enumValues };
}
function oneOfChoices(items) {
    return choiceOptions(items.map(item => item.const), items.map(item => item.title ?? item.const));
}
function buildPlan(key, property, required, message) {
    const title = property.title ?? key;
    const detail = [
        property.description,
        property.default === undefined ? undefined : `Default: ${JSON.stringify(property.default)}`,
    ].filter((line) => line !== undefined).join('\n');
    const question = {
        id: key,
        question: `${message}\n\n${title}${required ? '' : ' (optional)'}`,
        ...detail.length === 0 ? {} : { detail },
    };
    if (property.type === 'boolean') {
        return {
            key,
            required,
            kind: 'boolean',
            allowedValues: [true, false],
            labelToValue: new Map([['Yes', true], ['No', false]]),
            question: { ...question, options: [{ label: 'Yes' }, { label: 'No' }] },
        };
    }
    if (property.type === 'array' && property.items !== undefined) {
        if (property.items.enum !== undefined) {
            const choices = choiceOptions(property.items.enum);
            return {
                key,
                required,
                kind: 'array',
                allowedValues: choices.allowedValues,
                labelToValue: choices.labelToValue,
                question: { ...question, options: choices.options, multiSelect: true },
            };
        }
        if (property.items.anyOf !== undefined) {
            const choices = oneOfChoices(property.items.anyOf);
            return {
                key,
                required,
                kind: 'array',
                allowedValues: choices.allowedValues,
                labelToValue: choices.labelToValue,
                question: { ...question, options: choices.options, multiSelect: true },
            };
        }
    }
    if (property.enum !== undefined) {
        const choices = choiceOptions(property.enum, property.enumNames);
        return {
            key,
            required,
            kind: 'enum',
            allowedValues: choices.allowedValues,
            labelToValue: choices.labelToValue,
            question: { ...question, options: choices.options },
        };
    }
    if (property.oneOf !== undefined) {
        const choices = oneOfChoices(property.oneOf);
        return {
            key,
            required,
            kind: 'enum',
            allowedValues: choices.allowedValues,
            labelToValue: choices.labelToValue,
            question: { ...question, options: choices.options },
        };
    }
    if (property.type === 'number' || property.type === 'integer') {
        return { key, required, kind: property.type, question };
    }
    return { key, required, kind: 'string', question };
}
function invalidAnswer(plan, detail) {
    throw new Error(`Invalid elicitation answer for field ${JSON.stringify(plan.key)}: ${detail}`);
}
function convertAnswer(plan, answer) {
    const selected = answer?.selected ?? [];
    const custom = answer?.custom?.trim() ?? '';
    const hasCustom = custom.length > 0;
    switch (plan.kind) {
        case 'string':
            return hasCustom ? custom : selected[0];
        case 'number':
        case 'integer': {
            const raw = hasCustom ? custom : selected[0];
            if (raw === undefined || raw.length === 0)
                return undefined;
            const value = Number(raw);
            if (!Number.isFinite(value))
                invalidAnswer(plan, `expected a ${plan.kind}`);
            if (plan.kind === 'integer' && !Number.isInteger(value))
                invalidAnswer(plan, 'expected an integer');
            return value;
        }
        case 'boolean': {
            if (hasCustom) {
                const normalized = custom.toLowerCase();
                if (['true', 'yes', 'y', '1'].includes(normalized))
                    return true;
                if (['false', 'no', 'n', '0'].includes(normalized))
                    return false;
                invalidAnswer(plan, 'expected yes/no');
            }
            if (selected.length !== 1)
                return undefined;
            const value = plan.labelToValue?.get(selected[0]) ?? plan.allowedValues?.find(allowed => String(allowed) === selected[0]);
            if (typeof value !== 'boolean')
                invalidAnswer(plan, 'expected yes/no');
            return value;
        }
        case 'enum': {
            const raw = hasCustom ? custom : selected[0];
            if (raw === undefined || raw.length === 0)
                return undefined;
            const value = plan.labelToValue?.get(raw)
                ?? plan.allowedValues?.find(allowed => allowed === raw);
            if (value === undefined)
                invalidAnswer(plan, 'choose one of the offered options');
            return value;
        }
        case 'array': {
            const values = [];
            for (const label of selected) {
                const value = plan.labelToValue?.get(label) ?? plan.allowedValues?.find(allowed => allowed === label);
                if (typeof value !== 'string')
                    invalidAnswer(plan, 'choose only offered options');
                values.push(value);
            }
            if (hasCustom) {
                for (const part of custom.split(',').map(part => part.trim()).filter(Boolean)) {
                    const value = plan.labelToValue?.get(part) ?? plan.allowedValues?.find(allowed => allowed === part);
                    if (typeof value !== 'string')
                        invalidAnswer(plan, `unknown option ${JSON.stringify(part)}`);
                    values.push(value);
                }
            }
            if (values.length === 0)
                return undefined;
            return [...new Set(values)];
        }
    }
}
function isAnswered(answer) {
    return answer !== undefined
        && ((answer.selected?.length ?? 0) > 0 || (answer.custom?.trim().length ?? 0) > 0);
}
/** A user-questions confirmation used only when an elicitation schema has no fields. */
async function askEmptySchema(message, questioner, signal, agent, timeoutMs) {
    const id = 'mcp-elicitation-confirm';
    const answer = await questioner.ask({
        questions: [{
                id,
                question: message,
                options: [{ label: 'Accept' }, { label: 'Decline' }],
            }],
        ...agent === undefined ? {} : { agent },
        signal,
        timeoutMs,
    });
    const chosen = answer.answers.find(item => item.id === id);
    return chosen?.selected.includes('Accept') === true
        ? { action: 'accept', content: {} }
        : { action: 'decline' };
}
/**
 * URL-mode elicitation: show the server's message, the target domain and URL.
 * The user can consent either by clicking a one-time DSH consent link (which
 * records the answer and redirects to the target) or by choosing Continue
 * (which opens the default browser). Both paths return `accept` only after an
 * explicit user action.
 */
async function askUrlElicitation(message, rawUrl, questioner, signal, agent, timeoutMs, acceptedUrls, openUrl, createUrlConsentLink) {
    let url;
    try {
        url = new URL(rawUrl);
    }
    catch {
        throw new Error('URL elicitation requires a valid absolute URL');
    }
    if (url.protocol !== 'https:') {
        throw new Error(`URL elicitation requires an https URL (got ${JSON.stringify(url.protocol)})`);
    }
    // A 2026-07-28 server may re-issue the same URL request while the user is
    // still completing the out-of-band flow. Consent from this top-level call
    // covers those retries, so do not ask (or open the browser) again.
    if (acceptedUrls?.has(url.href) === true)
        return { action: 'accept' };
    const id = 'mcp-elicitation-url';
    const acceptLabel = 'Continue';
    const consentLink = createUrlConsentLink?.(url.href);
    const targetLine = consentLink === undefined
        ? `**Target URL:** \`${url.href}\``
        : `**Target URL:** [${url.href}](<${consentLink.url}>)`;
    const actionText = consentLink === undefined
        ? 'Choosing Continue opens the URL in your default browser.'
        : 'Clicking the link above opens the URL and counts as consent; choosing Continue opens it in your default browser instead.';
    const detail = `${targetLine}\n\n**Target domain:** ${url.host}\n\n${actionText} `
        + 'Only continue if you trust this domain.';
    const questionText = consentLink === undefined
        ? `${message}\n\nChoose Continue to open this URL in your default browser.`
        : `${message}\n\nClick the link to open this URL, or choose Continue to open it in your default browser.`;
    const questionAbort = new AbortController();
    const questionSignal = AbortSignal.any([signal, questionAbort.signal]);
    const prompt = questioner.ask({
        questions: [{
                id,
                header: 'MCP URL request',
                question: questionText,
                detail,
                options: [
                    { label: acceptLabel, description: 'Open this URL in the default browser and continue.' },
                    { label: 'Decline' },
                ],
            }],
        ...agent === undefined ? {} : { agent },
        signal: questionSignal,
        timeoutMs,
    });
    let answer;
    try {
        if (consentLink === undefined) {
            answer = await prompt;
        }
        else {
            const outcome = await Promise.race([
                prompt.then(value => ({ kind: 'answer', value })),
                consentLink.clicked.then(() => ({ kind: 'clicked' })),
            ]);
            if (outcome.kind === 'clicked') {
                // The route has consumed the token and redirected the browser. Close
                // the obsolete question panel without aborting the MCP request.
                questionAbort.abort(new Error('URL consent was given through the link'));
                void prompt.catch(() => undefined);
                acceptedUrls?.add(url.href);
                return { action: 'accept' };
            }
            answer = outcome.value;
        }
    }
    finally {
        consentLink?.dispose();
    }
    const chosen = answer.answers.find(item => item.id === id);
    if (chosen?.selected.includes(acceptLabel) !== true)
        return { action: 'decline' };
    await openUrl(url.href);
    acceptedUrls?.add(url.href);
    return { action: 'accept' };
}
/**
 * Convert one MCP elicitation request into a userQuestions flow and back into
 * an MCP ElicitResult. Throws when the answer cannot be converted (for
 * example a non-numeric answer to an integer field) or the question is
 * aborted; both fail the original MCP request.
 */
export async function answerElicitation(request, signal, questioner, agent, options = {}) {
    const timeouts = options.timeouts ?? DEFAULT_ELICITATION_TIMEOUTS;
    const params = request.params;
    if (params.mode === 'url') {
        return await askUrlElicitation(params.message, params.url, questioner, signal, agent, elicitationTimeoutFor(1, timeouts), options.acceptedUrls, options.openUrl ?? openExternalUrl, options.createUrlConsentLink);
    }
    if (params.mode !== undefined && params.mode !== 'form') {
        return { action: 'decline' };
    }
    const schema = params.requestedSchema;
    const properties = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    const plans = Object.entries(properties).map(([key, property]) => buildPlan(key, property, required.has(key), params.message));
    if (plans.length === 0) {
        return await askEmptySchema(params.message, questioner, signal, agent, elicitationTimeoutFor(1, timeouts));
    }
    const answer = await questioner.ask({
        questions: plans.map(plan => plan.question),
        ...agent === undefined ? {} : { agent },
        signal,
        timeoutMs: elicitationTimeoutFor(plans.length, timeouts),
    });
    const byId = new Map(answer.answers.map(item => [item.id, item]));
    const content = {};
    for (const plan of plans) {
        const item = byId.get(plan.key);
        if (!isAnswered(item)) {
            if (plan.required)
                return { action: 'decline' };
            continue;
        }
        const value = convertAnswer(plan, item);
        if (value === undefined) {
            if (plan.required)
                return { action: 'decline' };
            continue;
        }
        content[plan.key] = value;
    }
    return { action: 'accept', content };
}
