/**
 * Minimal 2025-11-25 Tasks server used by the legacy compatibility tests.
 * The 2.6 SDK keeps the 2025 Tasks vocabulary as types only, so this fixture
 * speaks the legacy wire shapes directly through the low-level Server.
 */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Server } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

type TaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled'

interface TaskState {
  taskId: string
  status: TaskStatus
  ttl: number
  createdAt: string
  lastUpdatedAt: string
  pollInterval: number
  readyAt: number
  kind: 'echo' | 'input'
  value?: string
}

const TASKS = new Map<string, TaskState>()

const LEGACY_TASK_POLL_INTERVAL_MS = (() => {
  const value = Number(process.env.LEGACY_TASK_POLL_INTERVAL_MS)
  return Number.isFinite(value) && value >= 0 ? value : 20
})()

const TaskIdParamsSchema = z.object({ taskId: z.string() }).passthrough()
const TaskSchema = z.object({
  taskId: z.string(),
  status: z.enum(['working', 'input_required', 'completed', 'failed', 'cancelled']),
  ttl: z.union([z.number(), z.null()]),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  pollInterval: z.number().optional(),
  statusMessage: z.string().optional(),
}).passthrough()
const CallToolResultSchema = z.record(z.string(), z.unknown())
const ToolCallParamsSchema = z.record(z.string(), z.unknown())

const TASK_VALUE_SCHEMA = {
  type: 'object',
  properties: { value: { type: 'string', title: 'Value' } },
  required: ['value'],
} as const

function iso(): string {
  return new Date().toISOString()
}

function taskView(task: TaskState): Record<string, unknown> {
  return {
    taskId: task.taskId,
    status: task.status,
    ttl: task.ttl,
    createdAt: task.createdAt,
    lastUpdatedAt: task.lastUpdatedAt,
    pollInterval: task.pollInterval,
  }
}

function settleIfReady(task: TaskState): void {
  if (task.status !== 'working' || Date.now() < task.readyAt) return
  task.status = task.kind === 'input' ? 'input_required' : 'completed'
  task.lastUpdatedAt = iso()
}

const server = new Server(
  { name: 'dsh-mcp-client-legacy-task-server', version: '1.0.0' },
  {
    capabilities: {
      tools: {},
      tasks: {
        list: {},
        cancel: {},
        requests: { tools: { call: {} } },
      },
    },
  },
)

server.setRequestHandler('tools/list', async () => ({
  tools: [
    {
      name: 'legacy_task_echo',
      description: 'A legacy 2025 task-required tool; echoes a fixed result after a short wait.',
      inputSchema: { type: 'object', properties: {} },
      execution: { taskSupport: 'required' },
    },
    {
      name: 'legacy_task_input',
      description: 'A legacy 2025 task-required tool that asks for one elicitation answer.',
      inputSchema: { type: 'object', properties: {} },
      execution: { taskSupport: 'required' },
    },
  ],
}))

server.setRequestHandler(
  'tools/call',
  { params: ToolCallParamsSchema, result: z.any() },
  async () => ({ content: [{ type: 'text' as const, text: 'this fixture requires task augmentation' }], isError: true }),
)

// The 2.6 Server always validates a tools/call handler result as a
// CallToolResult and rejects the legacy {task} shape. Middleware that returns
// without calling next skips that validation, so this fixture emits the 2025
// CreateTaskResult from middleware instead.
server.use('tools/call', async (request, _ctx, next) => {
  const params = request.params as unknown as {
    name?: string
    task?: unknown
  }
  if (params.name !== 'legacy_task_echo' && params.name !== 'legacy_task_input') {
    throw new Error(`unknown legacy task tool: ${JSON.stringify(params.name)}`)
  }
  if (params.task === undefined) return await next(request, _ctx)

  const task: TaskState = {
    taskId: randomUUID(),
    status: 'working',
    ttl: 60_000,
    createdAt: iso(),
    lastUpdatedAt: iso(),
    pollInterval: LEGACY_TASK_POLL_INTERVAL_MS,
    readyAt: Date.now() + 30,
    kind: params.name === 'legacy_task_input' ? 'input' : 'echo',
  }
  TASKS.set(task.taskId, task)
  return { task: taskView(task) } as never
})

server.setRequestHandler(
  'tasks/get',
  { params: TaskIdParamsSchema, result: TaskSchema },
  async (params) => {
    const task = TASKS.get(params.taskId)
    if (task === undefined) throw new Error('legacy task not found')
    settleIfReady(task)
    return taskView(task) as never
  },
)

server.setRequestHandler(
  'tasks/result',
  { params: TaskIdParamsSchema, result: CallToolResultSchema },
  async (params) => {
    const task = TASKS.get(params.taskId)
    if (task === undefined) throw new Error('legacy task not found')
    settleIfReady(task)

    if (task.status === 'input_required') {
      const answer = await server.elicitInput({
        mode: 'form',
        message: 'Provide a value for the legacy task.',
        requestedSchema: TASK_VALUE_SCHEMA as never,
        _meta: { 'io.modelcontextprotocol/related-task': { taskId: task.taskId } },
      })
      const related = (answer as { _meta?: Record<string, unknown> })._meta?.['io.modelcontextprotocol/related-task']
      if ((related as { taskId?: unknown } | undefined)?.taskId !== task.taskId) {
        throw new Error('client response omitted related-task metadata')
      }
      if (answer.action !== 'accept' || answer.content === undefined) {
        task.status = 'cancelled'
      } else {
        task.value = String(answer.content.value)
        task.status = 'completed'
      }
      task.lastUpdatedAt = iso()
    } else if (task.status === 'working') {
      // The client normally calls tasks/result only after seeing
      // input_required or a terminal status; waiting here also covers a
      // client that preemptively calls it while the task is still working.
      await delay(30)
      settleIfReady(task)
    }

    const text = task.status === 'completed'
      ? (task.kind === 'input' ? `legacy-task-input:${task.value}` : 'legacy-task-complete')
      : `legacy-task-${task.status}`
    return {
      content: [{ type: 'text', text }],
      isError: false,
      _meta: { 'io.modelcontextprotocol/related-task': { taskId: task.taskId } },
    } as never
  },
)

server.setRequestHandler(
  'tasks/list',
  {
    params: z.object({ cursor: z.string().optional() }).passthrough(),
    result: z.object({ tasks: z.array(TaskSchema), nextCursor: z.string().optional() }).passthrough(),
  },
  async (params) => {
    const all = [...TASKS.values()]
    const start = params.cursor === undefined ? 0 : Number(params.cursor)
    if (!Number.isInteger(start) || start < 0) throw new Error('invalid tasks/list cursor')
    const page = all.slice(start, start + 1)
    for (const task of page) settleIfReady(task)
    const next = start + page.length < all.length ? String(start + page.length) : undefined
    return {
      tasks: page.map(taskView),
      ...(next === undefined ? {} : { nextCursor: next }),
    } as never
  },
)

server.setRequestHandler(
  'tasks/cancel',
  { params: TaskIdParamsSchema, result: TaskSchema },
  async (params) => {
    const task = TASKS.get(params.taskId)
    if (task === undefined) throw new Error('legacy task not found')
    if (task.status !== 'completed' && task.status !== 'failed' && task.status !== 'cancelled') {
      task.status = 'cancelled'
      task.lastUpdatedAt = iso()
    }
    return taskView(task) as never
  },
)

await server.connect(new StdioServerTransport())
