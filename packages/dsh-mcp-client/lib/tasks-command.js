import { describeError } from './errors.js';
function resultText(result) {
    if (typeof result === 'object' && result !== null) {
        const content = result.content;
        if (Array.isArray(content)) {
            const text = content
                .filter((block) => typeof block === 'object' && block !== null
                && block.type === 'text'
                && typeof block.text === 'string')
                .map(block => block.text)
                .join('\n');
            if (text.length > 0)
                return text;
        }
    }
    try {
        return JSON.stringify(result) ?? String(result);
    }
    catch {
        return String(result);
    }
}
function clip(text, max = 1_500) {
    return text.length <= max ? text : `${text.slice(0, max)}…`;
}
function formatRecord(record) {
    let detail = '';
    if (record.status === 'completed' && record.result !== undefined) {
        detail = ` — ${clip(resultText(record.result))}`;
    }
    else if (record.error !== undefined) {
        detail = ` — ${clip(record.error)}`;
    }
    return `${record.serverName} ${record.taskId} [${record.status}] ${record.toolName} (${record.updatedAt})${detail}`;
}
export function renderTasks(records, filter) {
    const needle = filter.trim();
    const selected = records
        .filter(record => needle === '' || record.taskId.includes(needle) || record.serverName.includes(needle))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (selected.length === 0) {
        return needle === '' ? 'No persisted MCP tasks.' : `No persisted MCP tasks matching ${JSON.stringify(needle)}.`;
    }
    return selected.map(formatRecord).join('\n');
}
export function createTasksCommand(getRecords) {
    return {
        name: 'tasks',
        description: 'Show persisted MCP task IDs, their statuses, and recovered results.',
        handler: invocation => ({
            kind: 'success',
            text: renderTasks(getRecords(), invocation.rawInput),
        }),
    };
}
/** `/mcp-connector task-list`: query 2025-11-25 `tasks/list` on legacy servers that declare it. */
export function createTaskListCommand(options) {
    return {
        name: 'task-list',
        description: 'Query servers supporting 2025-11-25 tasks/list and show their task IDs.',
        handler: async (invocation) => {
            const filter = invocation.rawInput.trim();
            const names = options.serverNames.filter(name => filter === '' || name.includes(filter));
            if (names.length === 0)
                return { kind: 'success', text: 'No matching MCP servers.' };
            const lines = [];
            for (const name of names) {
                try {
                    const tasks = await options.list(name, invocation.signal);
                    if (tasks === undefined) {
                        lines.push(`${name}: tasks/list not supported (legacy 2025 capability not declared)`);
                        continue;
                    }
                    if (tasks.length === 0) {
                        lines.push(`${name}: no tasks`);
                        continue;
                    }
                    lines.push(`${name}: ${tasks.length} task${tasks.length === 1 ? '' : 's'}`);
                    for (const task of tasks) {
                        lines.push(`  ${task.taskId} [${task.status}]${task.statusMessage === undefined ? '' : ` ${task.statusMessage}`}`);
                    }
                }
                catch (error) {
                    lines.push(`${name}: failed — ${describeError(error)}`);
                }
            }
            return { kind: 'success', text: lines.join('\n') };
        },
    };
}
