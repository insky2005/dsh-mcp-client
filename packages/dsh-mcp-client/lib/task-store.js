/** DSH storage adapter for the host-neutral task record contract. */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { TaskRecordSchema } from '@insky2005/mcp-client-core';
export { TaskRecordSchema, TaskRecordStatusSchema, taskRecordKey } from '@insky2005/mcp-client-core';
export const TASK_RECORD_DOMAIN = defineDomain({
    name: 'dsh_mcp_client_tasks',
    version: 1,
    layout: 'per-record',
    tables: { tasks: domainTable(TaskRecordSchema) },
});
/** The production store over the DSH storage-domain facility. */
export class DomainTaskRecordStore {
    domain;
    table;
    constructor(domain) {
        this.domain = domain;
        this.table = this.domain.table('tasks');
    }
    get(key) {
        return this.table.get(key);
    }
    list() {
        return [...this.table.entries()].map(([, record]) => record);
    }
    async set(record) {
        await this.table.put(record.key, record);
    }
    async close() {
        await this.domain.close();
    }
}
/** Open the plugin's task domain when the profile has a storage-domain facility. */
export async function openTaskRecordStore(ctx) {
    const facility = ctx.get('storageDomain');
    if (facility === undefined)
        return undefined;
    return new DomainTaskRecordStore(await facility.open(TASK_RECORD_DOMAIN));
}
