const TOKEN = /\$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}/g;
const TOKEN_EXACT = /^\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}$/;
const SUSPECT = /\$\{[^}]*\}/g;
/** A referenced credential has not been configured. */
export class MissingCredentialError extends Error {
    code = 'MCP_CREDENTIAL_NOT_FOUND';
    constructor(message) {
        super(message);
        this.name = 'MissingCredentialError';
    }
}
/** Extract well-formed credential references from a configured string. */
export function credentialRefsIn(value) {
    return [...value.matchAll(TOKEN)].map(match => match[1]);
}
/** Reject `${...}` occurrences that are not exactly `${credential:NAME}`. */
export function assertTemplateSyntax(value, where) {
    for (const occurrence of value.matchAll(SUSPECT)) {
        if (!TOKEN_EXACT.test(occurrence[0])) {
            throw new Error(`${where}: "${occurrence[0]}" is not a credential template — use \${credential:REF}`);
        }
    }
}
/** Every configurable string that may contain a credential template. */
export function templatedFields(config) {
    if (config.transport === 'stdio') {
        return [
            [config.command ?? '', 'command'],
            ...(config.args ?? []).map((value, index) => [value, `args[${index}]`]),
            ...Object.entries(config.env ?? {}).map(([key, value]) => [value, `env.${key}`]),
            ...config.cwd === undefined || config.cwd === '' ? [] : [[config.cwd, 'cwd']],
        ];
    }
    return [
        [config.url ?? '', 'url'],
        ...Object.entries(config.headers ?? {}).map(([key, value]) => [value, `headers.${key}`]),
    ];
}
/** Remembers resolved secrets and removes them from arbitrary diagnostic text. */
export class SecretRedactor {
    secrets = new Set();
    /** Retain one secret and its URL-encoded spelling for redaction. */
    remember(value) {
        if (value !== undefined && value !== '') {
            this.secrets.add(value);
            this.secrets.add(encodeURIComponent(value));
        }
        return value;
    }
    /** Replace every remembered secret, longest first, with `[redacted]`. */
    redact(text) {
        let out = text;
        for (const secret of [...this.secrets].sort((a, b) => b.length - a.length)) {
            if (secret !== '')
                out = out.split(secret).join('[redacted]');
        }
        return out;
    }
}
async function resolveString(value, where, load, signal) {
    signal.throwIfAborted();
    assertTemplateSyntax(value, where);
    let out = '';
    let cursor = 0;
    for (const match of value.matchAll(TOKEN)) {
        const ref = match[1];
        const resolved = await load(ref);
        signal.throwIfAborted();
        if (resolved === undefined) {
            throw new MissingCredentialError(`${where}: credential "${ref}" is not configured — set it through DSH credentials or remove \${credential:${ref}}`);
        }
        out += value.slice(cursor, match.index) + resolved;
        cursor = match.index + match[0].length;
    }
    return out + value.slice(cursor);
}
/**
 * Resolve every template in one server config without mutating the configured
 * object. No credential service is required until a template is present.
 */
export async function resolveServerConfig(config, serverName, credentials, redactor, signal) {
    const prefix = `mcp-client(${serverName})`;
    // Validate every field first, including fields whose templates might not be
    // reached before an earlier lookup fails.
    for (const [value, field] of templatedFields(config))
        assertTemplateSyntax(value, `${prefix}.${field}`);
    const cache = new Map();
    const load = (ref) => {
        let pending = cache.get(ref);
        if (pending === undefined) {
            pending = (async () => {
                if (credentials === undefined) {
                    throw new MissingCredentialError(`${prefix}: credential "${ref}" requires DSH's credentials service, which is not mounted`);
                }
                let resolved;
                try {
                    resolved = await credentials.resolve(ref);
                }
                catch (error) {
                    throw new Error(`${prefix}: could not resolve credential "${ref}": ${redactor.redact(String(error?.message ?? error))}`);
                }
                return redactor.remember(resolved?.value);
            })();
            cache.set(ref, pending);
        }
        return pending;
    };
    const resolve = (value, field) => resolveString(value, `${prefix}.${field}`, load, signal);
    if (config.transport === 'stdio') {
        const args = [];
        for (const [index, value] of config.args.entries())
            args.push(await resolve(value, `args[${index}]`));
        const envEntries = [];
        for (const [key, value] of Object.entries(config.env))
            envEntries.push([key, await resolve(value, `env.${key}`)]);
        const cwd = config.cwd === undefined || config.cwd === '' ? config.cwd : await resolve(config.cwd, 'cwd');
        return {
            ...config,
            command: await resolve(config.command, 'command'),
            args,
            env: Object.fromEntries(envEntries),
            ...cwd === undefined ? {} : { cwd },
        };
    }
    const headerEntries = [];
    for (const [key, value] of Object.entries(config.headers))
        headerEntries.push([key, await resolve(value, `headers.${key}`)]);
    return {
        ...config,
        url: await resolve(config.url, 'url'),
        headers: Object.fromEntries(headerEntries),
    };
}
