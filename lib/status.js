/** Explain the one-server-per-name rule when the built-in manager owns a name. */
export function builtInConflictMessage(name) {
    return `serverName "${name}" 已被内置 MCP manager 使用。请先在 设置 → MCP（或 插件 → 连接器 → 自定义 MCP 服务器）中删除它，再在本插件配置里添加同名 server。`;
}
/** Explain why a server's tool registration was refused. */
export function toolConflictMessage(name, reason) {
    return `server "${name}" 的工具注册冲突：${reason}。请先停用或删除占用同名工具的插件，再重新加载本插件。`;
}
/** Explain why a server's resource provider registration was refused. */
export function resourceConflictMessage(name, reason) {
    return `server "${name}" 的资源注册冲突：${reason}。请先停用或删除占用同名 MCP resource provider 的插件，再重新加载本插件。`;
}
/** Render one status row. */
export function formatStatus({ name, status }) {
    switch (status.state) {
        case 'disabled':
            return `${name}: disabled`;
        case 'connecting':
            return `${name}: connecting`;
        case 'connected':
            return `${name}: connected, ${status.tools} ${status.tools === 1 ? 'tool' : 'tools'}`;
        case 'reconnecting':
            return `${name}: reconnecting (attempt ${status.attempt}/${status.maxAttempts})${status.nextRetryAt === undefined ? '' : `, next retry at ${new Date(status.nextRetryAt).toISOString()}`}${status.lastError === '' ? '' : ` — ${status.lastError}`}`;
        case 'authorizing':
            return `${name}: authorizing${status.authorizationUrl === undefined ? '' : ` — open ${status.authorizationUrl}`}${status.lastError === undefined ? '' : ` — ${status.lastError}`}`;
        case 'failed':
            return `${name}: failed: ${status.error}`;
        case 'conflict':
            return `${name}: conflict — ${status.message}`;
    }
}
/** Render the whole `/mcp-connector status` response. */
export function renderStatuses(entries) {
    if (entries.length === 0)
        return 'No MCP servers configured.';
    return entries.map(formatStatus).join('\n');
}
/** Build the `/mcp-connector status` command definition. */
export function createStatusCommand(getEntries) {
    return {
        name: 'status',
        description: 'Show configured MCP servers, their connection status, and tool counts.',
        handler: () => ({ kind: 'success', text: renderStatuses(getEntries()) }),
    };
}
