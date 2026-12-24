/** DSH storage adapter for the host-neutral task record contract. */
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { TaskRecordSchema, type TaskRecord, type TaskRecordStore } from '@insky2005/mcp-client-core'

export { TaskRecordSchema, TaskRecordStatusSchema, taskRecordKey } from '@insky2005/mcp-client-core'
export type { TaskRecord, TaskRecordStore } from '@insky2005/mcp-client-core'

export const TASK_RECORD_DOMAIN = defineDomain({
  name: 'dsh_mcp_client_tasks',
  version: 1,
  layout: 'per-record',
  tables: { tasks: domainTable<string, TaskRecord>(TaskRecordSchema) },
})

/** The production store over the DSH storage-domain facility. */
export class DomainTaskRecordStore implements TaskRecordStore {
  private readonly table

  constructor(private readonly domain: Domain<typeof TASK_RECORD_DOMAIN>) {
    this.table = this.domain.table('tasks')
  }

  get(key: string): TaskRecord | undefined {
    return this.table.get(key)
  }

  list(): TaskRecord[] {
    return [...this.table.entries()].map(([, record]) => record)
  }

  async set(record: TaskRecord): Promise<void> {
    await this.table.put(record.key, record)
  }

  async close(): Promise<void> {
    await this.domain.close()
  }
}

/** Open the plugin's task domain when the profile has a storage-domain facility. */
export async function openTaskRecordStore(
  ctx: { get(name: string): unknown },
): Promise<DomainTaskRecordStore | undefined> {
  const facility = ctx.get('storageDomain') as
    | { open(spec: typeof TASK_RECORD_DOMAIN): Promise<Domain<typeof TASK_RECORD_DOMAIN>> }
    | undefined
  if (facility === undefined) return undefined
  return new DomainTaskRecordStore(await facility.open(TASK_RECORD_DOMAIN))
}
