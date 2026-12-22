/** Turn arbitrary thrown values into a readable one-line diagnostic. */
function readCode(value) {
    const code = value.code;
    return typeof code === 'string' && code.length > 0 ? code : undefined;
}
/**
 * Flatten an error chain (Node fetch failures hide `ECONNREFUSED` in
 * `cause`) and include a machine code when it adds information. Never emit
 * stack traces or configuration values.
 */
export function describeError(error, seen = new Set()) {
    if (error instanceof Error) {
        if (seen.has(error))
            return '';
        seen.add(error);
        const message = error.message || error.name || 'Error';
        const parts = [message];
        const code = readCode(error);
        if (code !== undefined && !message.includes(code))
            parts.push(`[${code}]`);
        const cause = error.cause;
        if (cause !== undefined) {
            const detail = describeError(cause, seen);
            if (detail.length > 0 && !message.includes(detail))
                parts.push(`(${detail})`);
        }
        return parts.join(' ');
    }
    if (typeof error === 'string')
        return error;
    try {
        return JSON.stringify(error) ?? String(error);
    }
    catch {
        return String(error);
    }
}
