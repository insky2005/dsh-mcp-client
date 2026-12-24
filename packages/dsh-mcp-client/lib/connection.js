import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess';
import { McpSession, } from '@insky2005/mcp-client-core';
import { resolveServerConfig } from './templates.js';
import { openExternalUrl } from './url-open.js';
import { CLIENT_NAME, CLIENT_VERSION } from './version.js';
export { OAuthAuthorizationRequiredError, createTransport } from '@insky2005/mcp-client-core';
/** The DSH adapter's connection object. All protocol methods come from Core. */
export class McpConnection extends McpSession {
    /** Provider shape expected by `ctx.mcpResources`. */
    dshResources;
    constructor(name, config, options = {}) {
        const elicit = options.elicit === undefined
            ? undefined
            : (request, signal, context, elicitation) => options.elicit(request, signal, context, elicitation);
        const resolveConfig = async (signal, secrets) => {
            const resolved = await resolveServerConfig(config, name, options.credentials, secrets, signal);
            if (resolved.transport !== 'stdio')
                return resolved;
            return { ...resolved, env: { ...scrubbedParentEnv(), ...resolved.env } };
        };
        super(name, config, {
            ...elicit === undefined ? {} : { elicit },
            ...options.listChanged === undefined ? {} : { listChanged: options.listChanged },
            ...options.taskStore === undefined ? {} : { taskStore: options.taskStore },
            ...options.onWarning === undefined ? {} : { onWarning: options.onWarning },
            ...options.oauth === undefined ? {} : { oauth: options.oauth },
            ...options.onReconnected === undefined ? {} : { onReconnected: options.onReconnected },
            openAuthorizationUrl: options.openAuthorizationUrl ?? openExternalUrl,
            authorizationRequiredHint: serverName => `OAuth authorization is required — run /mcp-connector auth ${serverName}`,
            ...options.events === undefined ? {} : { events: options.events },
            resolveConfig,
            clientInfo: options.clientInfo ?? { name: CLIENT_NAME, version: CLIENT_VERSION },
        });
        this.dshResources = {
            request: async (request, exec) => await this.resources.request(request, {
                signal: exec.signal,
                ...exec.agent === undefined ? {} : { context: exec.agent },
            }),
        };
    }
}
