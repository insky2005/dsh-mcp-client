import { Config } from './config.js';
import { McpConnection } from './connection.js';
import { answerElicitation } from './elicitation.js';
import { describeError } from './errors.js';
import { openExternalUrl } from './url-open.js';
import { UrlConsentBroker } from './url-consent.js';
import { builtInConflictMessage, createStatusCommand, formatStatus, renderStatuses, resourceConflictMessage, toolConflictMessage, } from './status.js';
import { createPromptCommand } from './prompts.js';
import { createTasksCommand, createTaskListCommand } from './tasks-command.js';
import { openTaskRecordStore } from './task-store.js';
import { buildToolDefinitions, registerToolDefinitions } from './tools.js';
import { credentialRefsIn, templatedFields } from './templates.js';
import { McpOAuth, OAuthCallbackBroker } from './oauth.js';
import { createServerAdminApi } from './server-admin.js';
import { createConnectorCommand } from './connector-command.js';
import { publicToolName } from './naming.js';
export { Config };
export { publicToolName } from './naming.js';
export { McpConnection } from './connection.js';
export { renderPromptMessages } from './prompts.js';
/** Cordis plugin name used by loader diagnostics. */
export const name = 'insky2005-dsh-mcp-client';
/** Services required by this plugin. `mcpManager`, `mcpResources` and `userQuestions` are looked up optionally. */
export const inject = ['tools', 'commands'];
/**
 * Read the built-in manager's server names for the one-server-per-name rule.
 * This is a read-only query: this plugin never asks the manager to connect
 * anything. A profile without the manager simply has no conflicts to check.
 */
function readBuiltInServerNames(ctx) {
    try {
        const manager = ctx.get('mcpManager');
        if (manager === undefined || typeof manager.list !== 'function')
            return new Set();
        const listed = manager.list();
        if (!Array.isArray(listed))
            return new Set();
        const names = new Set();
        for (const item of listed) {
            if (typeof item === 'object' && item !== null) {
                const value = item.name;
                if (typeof value === 'string')
                    names.add(value);
            }
        }
        return names;
    }
    catch (error) {
        ctx.logger.warn(`mcp-client: could not read the built-in MCP manager's server list: ${describeError(error)}`);
        return new Set();
    }
}
/** Optional services this configuration needs before its connections can start. */
function requiredOptionalServices(config) {
    const servers = Object.values(config.servers).filter(server => server.enabled !== false);
    const oauthServers = servers.filter(server => server.transport === 'streamable-http' && server.oauth !== undefined);
    const usesCredentials = oauthServers.length > 0 || servers.some(server => templatedFields(server).some(([value]) => credentialRefsIn(value).length > 0));
    const services = [];
    if (usesCredentials)
        services.push('credentials');
    if (oauthServers.length > 0)
        services.push('webServer');
    return services;
}
/**
 * Start the plugin. OAuth/template configurations need optional services that
 * can mount after this plugin during DSH startup. Rather than reading
 * `ctx.get()` once and permanently reporting "service unavailable", schedule
 * the real setup through Cordis' optional injection callback and return; the
 * child fiber starts as soon as the required services are available, and is
 * unloaded/reloaded with them.
 */
export async function apply(ctx, config) {
    const missing = requiredOptionalServices(config).filter(name => ctx.get(name) === undefined);
    const inject = ctx.inject;
    if (missing.length > 0 && typeof inject === 'function') {
        inject.call(ctx, missing, inner => applyConfigured(inner, config));
        return;
    }
    await applyConfigured(ctx, config);
}
/**
 * Connect every configured server, register its tools, and expose
 * `/mcp-connector status`. One server's failure or conflict is recorded in its
 * status only; it never rejects activation or affects the other servers.
 */
async function applyConfigured(ctx, config) {
    const serverNames = Object.keys(config.servers);
    const records = new Map();
    for (const serverName of serverNames) {
        const enabled = config.servers[serverName].enabled !== false;
        records.set(serverName, { state: enabled ? { state: 'connecting' } : { state: 'disabled' }, tools: [] });
    }
    const statusEntries = () => serverNames.map((serverName) => {
        const record = records.get(serverName);
        return { name: serverName, status: record?.connection?.status ?? record?.state ?? { state: 'connecting' } };
    });
    // All resources of this plugin instance are registered under ONE effect.
    // The cleanup list is dynamic because servers connect asynchronously, and
    // is drained in reverse registration order: tools first, then connections,
    // then the command.
    const cleanups = [];
    let disposed = false;
    ctx.effect(() => () => {
        disposed = true;
        const pending = cleanups.splice(0).reverse();
        return (async () => {
            for (const cleanup of pending) {
                try {
                    await cleanup();
                }
                catch (error) {
                    ctx.logger.warn(`mcp-client: cleanup failed: ${describeError(error)}`);
                }
            }
        })();
    }, 'mcp-client.lifecycle');
    let taskStore;
    try {
        taskStore = await openTaskRecordStore(ctx);
    }
    catch (error) {
        ctx.logger.warn(`mcp-client: could not open the durable task store: ${describeError(error)}`);
    }
    if (taskStore !== undefined) {
        const store = taskStore;
        cleanups.push(() => store.close());
    }
    // All human commands share one `/mcp-connector` entry so the palette stays
    // compact. Subcommands delegate to the existing status/prompt/task/OAuth
    // handlers; the old `/mcp-*` command names are intentionally not registered.
    const statusCommand = createStatusCommand(statusEntries);
    const promptCommand = createPromptCommand({
        serverNames,
        getConnection: serverName => records.get(serverName)?.connection,
    });
    const tasksCommand = createTasksCommand(() => taskStore?.list() ?? []);
    const taskListCommand = createTaskListCommand({
        serverNames,
        list: async (serverName, signal) => {
            const connection = records.get(serverName)?.connection;
            if (connection === undefined)
                throw new Error(`server ${JSON.stringify(serverName)} is not connected`);
            return await connection.listLegacyTasks(signal);
        },
    });
    const subcommands = [
        {
            name: 'status',
            usage: 'status [serverName]',
            description: 'Show server statuses; pass a serverName to list its registered tools.',
            handler: (invocation, args) => {
                const serverName = args.trim();
                if (serverName === '')
                    return statusCommand.handler(invocation);
                const entry = statusEntries().find(item => item.name === serverName);
                if (entry === undefined) {
                    return { kind: 'error', text: `MCP server ${JSON.stringify(serverName)} is not configured.` };
                }
                const prefix = `mcp__${serverName}__`;
                const toolNames = ctx.tools.getAll()
                    .map(definition => definition.name)
                    .filter(name => name.startsWith(prefix))
                    .sort((a, b) => a.localeCompare(b));
                const lines = [formatStatus(entry), toolNames.length === 0 ? 'Tools: none' : 'Tools:'];
                for (const name of toolNames)
                    lines.push(`  - ${name}`);
                return { kind: 'success', text: lines.join('\n') };
            },
        },
        {
            name: 'prompt',
            usage: 'prompt <server> [prompt] [JSON arguments]',
            description: promptCommand.description,
            handler: (invocation, args) => promptCommand.handler({ ...invocation, rawInput: args }),
        },
        {
            name: 'auth',
            usage: 'auth <serverName>',
            description: 'Force a fresh OAuth authorization for a configured streamable-http MCP server.',
            handler: async (_invocation, args) => {
                const serverName = args.trim();
                if (serverName === '')
                    return { kind: 'error', text: 'Usage: /mcp-connector auth <serverName>' };
                const connection = records.get(serverName)?.connection;
                if (connection === undefined) {
                    return { kind: 'error', text: `MCP server ${JSON.stringify(serverName)} is not configured or has no live connection.` };
                }
                try {
                    const outcome = await connection.authorize();
                    return {
                        kind: 'success',
                        text: outcome === 'pending'
                            ? `OAuth authorization started for ${serverName}. Complete it in the browser; /mcp-connector status shows progress.`
                            : `OAuth authorization for ${serverName} is complete.`,
                    };
                }
                catch (error) {
                    return { kind: 'error', text: describeError(error) };
                }
            },
        },
        {
            name: 'reconnect',
            usage: 'reconnect <serverName>',
            description: 'Reconnect a configured MCP server immediately (passive; does not start browser authorization).',
            handler: async (_invocation, args) => {
                const serverName = args.trim();
                if (serverName === '')
                    return { kind: 'error', text: 'Usage: /mcp-connector reconnect <serverName>' };
                const connection = records.get(serverName)?.connection;
                if (connection === undefined) {
                    return { kind: 'error', text: `MCP server ${JSON.stringify(serverName)} is not configured or has no live connection.` };
                }
                try {
                    await connection.reconnectNow();
                    return {
                        kind: 'success',
                        text: `Reconnect attempt finished.\n${renderStatuses([{ name: serverName, status: connection.status }])}`,
                    };
                }
                catch (error) {
                    return { kind: 'error', text: describeError(error) };
                }
            },
        },
        {
            name: 'logout',
            usage: 'logout <serverName>',
            description: 'Clear saved OAuth credentials for a server and require a fresh authorization.',
            handler: async (_invocation, args) => {
                const serverName = args.trim();
                if (serverName === '')
                    return { kind: 'error', text: 'Usage: /mcp-connector logout <serverName>' };
                const serverConfig = config.servers[serverName];
                if (serverConfig === undefined) {
                    return { kind: 'error', text: `MCP server ${JSON.stringify(serverName)} is not configured.` };
                }
                if (serverConfig.transport !== 'streamable-http' || serverConfig.oauth === undefined) {
                    return { kind: 'error', text: `OAuth is not configured for MCP server ${JSON.stringify(serverName)}.` };
                }
                if (serverConfig.enabled === false) {
                    return { kind: 'error', text: `MCP server ${JSON.stringify(serverName)} is disabled. Enable it before clearing its OAuth credentials.` };
                }
                const connection = records.get(serverName)?.connection;
                if (connection === undefined) {
                    return { kind: 'error', text: `MCP server ${JSON.stringify(serverName)} is not configured or has no live connection.` };
                }
                try {
                    await connection.clearOAuthCredentials();
                    return {
                        kind: 'success',
                        text: `OAuth credentials cleared for ${serverName}. Run /mcp-connector auth ${serverName} to authorize again.`,
                    };
                }
                catch (error) {
                    return { kind: 'error', text: describeError(error) };
                }
            },
        },
        {
            name: 'tasks',
            usage: 'tasks [taskId | serverName fragment]',
            description: tasksCommand.description,
            handler: (invocation, args) => tasksCommand.handler({ ...invocation, rawInput: args }),
        },
        {
            name: 'task-list',
            usage: 'task-list [serverName]',
            description: taskListCommand.description,
            handler: (invocation, args) => taskListCommand.handler({ ...invocation, rawInput: args }),
        },
    ];
    cleanups.push(ctx.commands.register(createConnectorCommand(subcommands)));
    const credentials = ctx.get('credentials');
    const builtInNames = readBuiltInServerNames(ctx);
    const userQuestions = ctx.get('userQuestions');
    let urlConsentBroker;
    const webServer = ctx.get('webServer');
    if (webServer !== undefined) {
        try {
            urlConsentBroker = new UrlConsentBroker(webServer);
            cleanups.push(() => urlConsentBroker?.dispose());
        }
        catch (error) {
            ctx.logger.warn(`mcp-client: could not register the URL consent route: ${describeError(error)}`);
        }
    }
    // The visual server manager uses an authenticated same-origin JSON route
    // backed by configEditor. Servers are ordinary (non-volatile) config, so a
    // save must go through the normal Loader reconciliation and rebuild paths.
    const configEditor = ctx.get('configEditor');
    if (webServer !== undefined && configEditor !== undefined) {
        try {
            const serverAdmin = createServerAdminApi({
                webServer: webServer,
                configEditor,
                packageName: '@insky2005/dsh-mcp-client',
                getServers: () => config.servers,
                getRuntime: () => Object.fromEntries(serverNames.map((serverName) => {
                    const record = records.get(serverName);
                    return [serverName, {
                            status: record?.connection?.status ?? record?.state ?? { state: 'connecting' },
                            tools: record?.tools ?? [],
                        }];
                })),
                reconnect: async (serverName) => {
                    const connection = records.get(serverName)?.connection;
                    if (connection === undefined) {
                        throw new Error(`MCP server ${JSON.stringify(serverName)} is not configured or has no live connection.`);
                    }
                    await connection.reconnectNow();
                },
                authorize: async (serverName) => {
                    const serverConfig = config.servers[serverName];
                    if (serverConfig === undefined
                        || serverConfig.transport !== 'streamable-http'
                        || serverConfig.oauth === undefined) {
                        throw new Error(`OAuth is not configured for MCP server ${JSON.stringify(serverName)}.`);
                    }
                    const connection = records.get(serverName)?.connection;
                    if (connection === undefined) {
                        throw new Error(`MCP server ${JSON.stringify(serverName)} is not configured or has no live connection.`);
                    }
                    return await connection.authorize();
                },
                clearOAuth: async (serverName) => {
                    const serverConfig = config.servers[serverName];
                    if (serverConfig === undefined
                        || serverConfig.transport !== 'streamable-http'
                        || serverConfig.oauth === undefined) {
                        throw new Error(`OAuth is not configured for MCP server ${JSON.stringify(serverName)}.`);
                    }
                    const connection = records.get(serverName)?.connection;
                    if (connection === undefined) {
                        throw new Error(`MCP server ${JSON.stringify(serverName)} is not configured or has no live connection.`);
                    }
                    await connection.clearOAuthCredentials();
                },
                listResources: async (serverName) => {
                    const connection = records.get(serverName)?.connection;
                    if (connection === undefined) {
                        throw new Error(`MCP server ${JSON.stringify(serverName)} is not configured or has no live connection.`);
                    }
                    if (connection.status.state !== 'connected') {
                        throw new Error(`MCP server ${JSON.stringify(serverName)} is not connected (${connection.status.state}).`);
                    }
                    const signal = new AbortController().signal;
                    const resources = await connection.listResources(signal);
                    const resourceTemplates = await connection.listResourceTemplates(signal);
                    return { resources, resourceTemplates };
                },
                listPrompts: async (serverName) => {
                    const connection = records.get(serverName)?.connection;
                    if (connection === undefined) {
                        throw new Error(`MCP server ${JSON.stringify(serverName)} is not configured or has no live connection.`);
                    }
                    if (connection.status.state !== 'connected') {
                        throw new Error(`MCP server ${JSON.stringify(serverName)} is not connected (${connection.status.state}).`);
                    }
                    const signal = new AbortController().signal;
                    return { prompts: await connection.listPrompts(signal) };
                },
                onWarning: message => ctx.logger.warn(message),
            });
            cleanups.push(() => serverAdmin.dispose());
        }
        catch (error) {
            ctx.logger.warn(`mcp-client: could not register the server management API: ${describeError(error)}`);
        }
    }
    let oauthCallbackBroker;
    const needsOAuthCallback = serverNames.some(serverName => {
        const server = config.servers[serverName];
        return server.enabled !== false && server.transport === 'streamable-http' && server.oauth !== undefined;
    });
    if (webServer !== undefined && needsOAuthCallback) {
        try {
            const onRequest = ctx.on;
            oauthCallbackBroker = typeof onRequest === 'function'
                ? new OAuthCallbackBroker(webServer, handler => onRequest.call(ctx, 'webserver/request', handler))
                : new OAuthCallbackBroker(webServer);
            cleanups.push(() => oauthCallbackBroker?.dispose());
        }
        catch (error) {
            ctx.logger.warn(`mcp-client: could not register the OAuth callback route: ${describeError(error)}`);
        }
    }
    await Promise.all(serverNames.map(async (serverName) => {
        const record = records.get(serverName);
        const serverConfig = config.servers[serverName];
        // A disabled server is left completely alone: no child process, no HTTP
        // connection, and no tools/resources registered. Its config stays intact
        // and the management page can turn it back on through a normal reload.
        if (serverConfig.enabled === false)
            return;
        if (builtInNames.has(serverName)) {
            const message = builtInConflictMessage(serverName);
            record.state = { state: 'conflict', message };
            ctx.logger.warn(`mcp-client: skipping "${serverName}": ${message}`);
            return;
        }
        const elicitationTimeouts = {
            minimumMs: serverConfig.elicitationTimeoutMs,
            perQuestionMs: serverConfig.elicitationQuestionTimeoutMs,
        };
        const elicit = userQuestions === undefined
            ? undefined
            : (request, signal, agent, context) => answerElicitation(request, signal, userQuestions, agent, {
                timeouts: elicitationTimeouts,
                acceptedUrls: context.acceptedUrls,
                waitForElicitationComplete: context.waitForElicitationComplete,
                cancelRequest: context.cancelRequest,
                requestSettled: context.requestSettled,
                openUrl: openExternalUrl,
                serverName,
                ...urlConsentBroker === undefined ? {} : {
                    createUrlConsentLink: (targetUrl) => urlConsentBroker.link(targetUrl),
                },
            });
        let toolRegistration;
        let listChangesReady = false;
        let pendingChangedTools;
        const disabledToolNames = new Set(serverConfig.disabledTools);
        const describeTools = (tools) => tools.map(tool => ({
            name: publicToolName(serverName, tool.name),
            rawName: tool.name,
            description: tool.description ?? '',
            inputSchema: (tool.inputSchema ?? {}),
            timeoutMs: serverConfig.toolCallTimeoutMs,
            taskSupport: tool.execution?.taskSupport ?? null,
            enabled: !disabledToolNames.has(tool.name),
        }));
        const enabledTools = (tools) => tools.filter(tool => !disabledToolNames.has(tool.name));
        const replaceToolsFromList = (nextTools) => {
            if (disposed || connection === undefined)
                return;
            const nextToolList = enabledTools(nextTools);
            let nextDefinitions;
            try {
                nextDefinitions = buildToolDefinitions(ctx, { serverName, tools: nextToolList, connection });
            }
            catch (error) {
                ctx.logger.warn(`mcp-client(${serverName}): could not rebuild tools after list change: ${describeError(error)}`);
                return;
            }
            const previous = toolRegistration;
            if (previous === undefined) {
                try {
                    const dispose = registerToolDefinitions(ctx, nextDefinitions);
                    toolRegistration = { definitions: nextDefinitions, dispose };
                    cleanups.push(() => toolRegistration?.dispose());
                    connection.setToolCount(nextToolList.length);
                    record.tools = describeTools(nextTools);
                    record.state = connection.status;
                }
                catch (error) {
                    record.state = { state: 'conflict', message: toolConflictMessage(serverName, describeError(error)) };
                    ctx.logger.warn(`mcp-client(${serverName}): could not register reconnected tools: ${describeError(error)}`);
                }
                return;
            }
            const previousTools = record.tools;
            previous.dispose();
            try {
                const dispose = registerToolDefinitions(ctx, nextDefinitions);
                toolRegistration = { definitions: nextDefinitions, dispose };
                connection.setToolCount(nextToolList.length);
                record.tools = describeTools(nextTools);
                record.state = connection.status;
            }
            catch (error) {
                let restoreError;
                try {
                    const dispose = registerToolDefinitions(ctx, previous.definitions);
                    toolRegistration = { definitions: previous.definitions, dispose };
                    record.tools = previousTools;
                }
                catch (caught) {
                    restoreError = caught;
                    toolRegistration = undefined;
                    record.tools = [];
                }
                ctx.logger.warn(`mcp-client(${serverName}): could not apply tool list change: ${describeError(error)}`
                    + (restoreError === undefined ? '' : `; could not restore previous tools: ${describeError(restoreError)}`));
            }
        };
        const onToolsChanged = (error, tools) => {
            if (error !== null) {
                ctx.logger.warn(`mcp-client(${serverName}): tools list change refresh failed: ${describeError(error)}`);
                return;
            }
            if (tools === null)
                return;
            if (!listChangesReady) {
                pendingChangedTools = tools;
                return;
            }
            replaceToolsFromList(tools);
        };
        const listChanged = {
            tools: { onChanged: onToolsChanged },
            prompts: {
                onChanged: (error) => {
                    if (error !== null)
                        ctx.logger.warn(`mcp-client(${serverName}): prompts list change refresh failed: ${describeError(error)}`);
                },
            },
            resources: {
                onChanged: (error) => {
                    if (error !== null)
                        ctx.logger.warn(`mcp-client(${serverName}): resources list change refresh failed: ${describeError(error)}`);
                },
            },
        };
        let oauth;
        if (serverConfig.transport === 'streamable-http' && serverConfig.oauth !== undefined) {
            if (credentials === undefined || oauthCallbackBroker === undefined) {
                const message = credentials === undefined
                    ? `server "${serverName}": OAuth requires DSH's ctx.credentials service`
                    : `server "${serverName}": OAuth callback needs the DSH webServer service`;
                record.state = { state: 'failed', error: message };
                ctx.logger.warn(`mcp-client: ${message}`);
                return;
            }
            try {
                oauth = new McpOAuth(serverName, serverConfig.url, serverConfig.oauth, credentials, oauthCallbackBroker, {
                    credentialNamespace: 'insky2005-dsh-mcp-client',
                    clientName: 'DeepSeek Harness',
                });
            }
            catch (error) {
                record.state = { state: 'failed', error: describeError(error) };
                ctx.logger.warn(`mcp-client(${serverName}): ${describeError(error)}`);
                return;
            }
        }
        const connection = new McpConnection(serverName, serverConfig, {
            ...elicit === undefined ? {} : { elicit },
            listChanged,
            ...taskStore === undefined ? {} : { taskStore },
            ...credentials === undefined ? {} : { credentials },
            ...oauth === undefined ? {} : { oauth },
            onReconnected: nextTools => replaceToolsFromList(nextTools),
            onWarning: message => ctx.logger.warn(message),
        });
        record.connection = connection;
        cleanups.push(() => connection.dispose());
        try {
            const tools = await connection.connect();
            // The plugin may have been unloaded while connect() was pending; the
            // lifecycle cleanup already drained its list, so do not add resources now.
            if (disposed)
                return;
            const nextToolList = enabledTools(tools);
            let definitions;
            try {
                definitions = buildToolDefinitions(ctx, { serverName, tools: nextToolList, connection });
            }
            catch (error) {
                record.connection = undefined;
                record.state = { state: 'failed', error: describeError(error) };
                ctx.logger.warn(`mcp-client(${serverName}): could not build tool definitions: ${describeError(error)}`);
                await connection.dispose();
                return;
            }
            let disposeTools;
            try {
                disposeTools = registerToolDefinitions(ctx, definitions);
            }
            catch (error) {
                record.connection = undefined;
                record.tools = [];
                const message = toolConflictMessage(serverName, describeError(error));
                record.state = { state: 'conflict', message };
                ctx.logger.warn(`mcp-client: skipping "${serverName}": ${message}`);
                // The server is connected but publishes no tools; do not leave it open.
                await connection.dispose();
                return;
            }
            toolRegistration = { definitions, dispose: disposeTools };
            cleanups.push(() => toolRegistration?.dispose());
            record.tools = describeTools(tools);
            connection.setToolCount(nextToolList.length);
            // Resources are optional: a profile without the shared mcp-resources
            // service still gets tools and /mcp-connector status, just no resource provider.
            const resourceRuntime = ctx.get('mcpResources');
            if (resourceRuntime !== undefined) {
                try {
                    cleanups.push(resourceRuntime.register(serverName, connection.dshResources));
                }
                catch (error) {
                    // A foreign provider owns this serverName: keep the server's tool
                    // registration all-or-nothing and report the conflict in status.
                    disposeTools();
                    record.connection = undefined;
                    record.tools = [];
                    const message = resourceConflictMessage(serverName, describeError(error));
                    record.state = { state: 'conflict', message };
                    ctx.logger.warn(`mcp-client: skipping "${serverName}": ${message}`);
                    await connection.dispose();
                    return;
                }
            }
            record.state = connection.status;
            listChangesReady = true;
            if (pendingChangedTools !== undefined) {
                const pending = pendingChangedTools;
                pendingChangedTools = undefined;
                replaceToolsFromList(pending);
            }
        }
        catch (error) {
            // connect() has already recorded a more specific failed status.
            record.connection = undefined;
            record.state = connection.status;
            ctx.logger.warn(`mcp-client(${serverName}): ${describeError(error)}`);
        }
    }));
    // Credential services can change after plugin startup. Re-resolve the
    // affected server immediately instead of waiting for the next manual reload.
    const on = ctx.on;
    if (typeof on === 'function') {
        const refsByServer = new Map();
        for (const serverName of serverNames) {
            const serverConfig = config.servers[serverName];
            if (serverConfig.enabled === false)
                continue;
            const refs = new Set(templatedFields(serverConfig).flatMap(([value]) => credentialRefsIn(value)));
            if (refs.size > 0)
                refsByServer.set(serverName, refs);
        }
        if (refsByServer.size > 0) {
            const off = on.call(ctx, 'credentials/reference-updated', (payload) => {
                const ref = String(payload);
                for (const [serverName, refs] of refsByServer) {
                    if (refs.has(ref))
                        records.get(serverName)?.connection?.credentialsChanged();
                }
            });
            if (typeof off === 'function')
                cleanups.push(off);
        }
        const hasOAuth = serverNames.some(serverName => {
            const server = config.servers[serverName];
            return server.enabled !== false && server.transport === 'streamable-http' && server.oauth !== undefined;
        });
        if (hasOAuth) {
            const off = on.call(ctx, 'credentials/record-updated', (payload) => {
                const key = String(payload);
                for (const serverName of serverNames) {
                    if (config.servers[serverName].enabled === false)
                        continue;
                    const connection = records.get(serverName)?.connection;
                    if (connection?.oauthCredentialKey === key)
                        connection.oauthRecordChanged();
                }
            });
            if (typeof off === 'function')
                cleanups.push(off);
        }
    }
}
