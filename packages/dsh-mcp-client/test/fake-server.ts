/**
 * Fake MCP servers built with the official `@modelcontextprotocol/server`
 * SDK, used by the tests and by manual local verification.
 *
 * CLI:
 *   node test/fake-server.ts modern   # 2026-07-28-capable stdio server
 *   node test/fake-server.ts legacy   # legacy 2025 handshake stdio server
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { pathToFileURL } from 'node:url'
import {
  McpServer,
  ResourceTemplate,
  createMcpHandler,
  inputRequired,
  inputResponse,
  legacyStatelessFallback,
  UrlElicitationRequiredError,
  type McpServerFactory,
} from '@modelcontextprotocol/server'
import { InMemoryTaskStore, TasksExtension } from '@modelcontextprotocol/server/ext/tasks'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

// Demo knob: stretch the simulated out-of-band wait so its UI is visible.
const FAKE_URL_DELAY_MS = (() => {
  const value = Number(process.env.FAKE_URL_DELAY_MS)
  return Number.isFinite(value) && value >= 0 ? value : 250
})()

export const FAKE_TOOL_NAMES = ['echo', 'add', 'fail', 'slow', 'dotted.name', 'structured', 'pid', 'elicit_form', 'elicit_twice', 'elicit_loop', 'elicit_url'] as const
export const FAKE_RESOURCE_URIS = ['note://welcome', 'blob://tiny', 'broken://resource', 'slow://wait'] as const
export const FAKE_RESOURCE_TEMPLATE = 'greeting://{name}'
export const FAKE_PROMPT_NAMES = ['greeting', 'multi', 'rich'] as const

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const ELICIT_FORM_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', title: 'Your name', description: 'Name to greet' },
    count: { type: 'integer', title: 'Count', minimum: 1, maximum: 10 },
    color: { type: 'string', title: 'Color', enum: ['red', 'blue'], enumNames: ['Red', 'Blue'] },
    approved: { type: 'boolean', title: 'Approved' },
    tags: { type: 'array', title: 'Tags', items: { type: 'string', enum: ['a', 'b', 'c'] } },
    comment: { type: 'string', title: 'Comment', description: 'Optional comment' },
  },
  required: ['name', 'count', 'color', 'approved'],
}

const ELICIT_CONFIRM_SCHEMA = {
  type: 'object',
  properties: {
    confirm: { type: 'boolean', title: 'Confirm' },
  },
  required: ['confirm'],
}

const ELICIT_VALUE_SCHEMA = {
  type: 'object',
  properties: {
    value: { type: 'string', title: 'Value' },
  },
  required: ['value'],
}

export interface FakeServerOptions {
  /** Register no tools at all (the server still advertises the tools capability). */
  empty?: boolean
  /** Register demo resources (default true); false omits the resources capability entirely. */
  resources?: boolean
  /** Register demo prompts (default true); false omits the prompts capability entirely. */
  prompts?: boolean
  /** Advertise listChanged, open subscription support, and expose mutate_tools. */
  listChanged?: boolean
  /** Shared across per-request HTTP server instances so the dynamic list survives. */
  listChangedState?: { dynamicTool: boolean }
  /** Install the 2026 Tasks extension and register task_echo / task_input tools. */
  tasks?: boolean
  /** Register a legacy tool that first answers with URLElicitationRequiredError (-32042). */
  urlElicitationRequired?: boolean
  /** Reuse an existing task store (e.g. across per-request server instances). */
  taskStore?: InMemoryTaskStore
  /** Override the Tasks extension's default poll interval (default 25ms in tests). */
  taskPollIntervalMs?: number
  /** Add a resources/read that answers with a 2026 CreateTaskResult. */
  taskRequests?: boolean
  /** Simulate a legacy URL flow that returns directly without notifications/elicitation/complete. */
  skipElicitationCompletion?: boolean
}

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('server-side cancellation'))
      return
    }
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new Error('server-side cancellation'))
    }, { once: true })
  })
}

/** Create a fresh fake MCP server with a small, deterministic tool set. */
export function createFakeServer(options: FakeServerOptions = {}): McpServer {
  const taskStore = options.tasks === true ? (options.taskStore ?? new InMemoryTaskStore()) : undefined
  const tasksExtension = taskStore === undefined
    ? undefined
    : new TasksExtension(taskStore, {
        defaultTtlMs: 60_000,
        defaultPollIntervalMs: options.taskPollIntervalMs ?? 25,
      })
  const server = new McpServer(
    { name: 'dsh-mcp-client-fake', version: '1.0.0' },
    {
      capabilities: {
        tools: options.listChanged === true ? { listChanged: true } : {},
        ...(options.resources === false ? {} : { resources: options.listChanged === true ? { listChanged: true } : {} }),
        ...(options.prompts === false ? {} : { prompts: options.listChanged === true ? { listChanged: true } : {} }),
      },
      ...tasksExtension === undefined ? {} : { extensions: [tasksExtension] },
    },
  )

  if (options.resources !== false) {
    server.registerResource(
      'welcome',
      'note://welcome',
      { title: 'Welcome note', description: 'A small Markdown note.', mimeType: 'text/markdown' },
      async uri => ({
        contents: [{ uri: uri.href, mimeType: 'text/markdown', text: '# Welcome\n\nHello from the fake MCP server.' }],
      }),
    )

    server.registerResource(
      'tiny-blob',
      'blob://tiny',
      { title: 'Tiny binary', description: 'A small binary resource.', mimeType: 'application/octet-stream' },
      async uri => ({
        contents: [{ uri: uri.href, mimeType: 'application/octet-stream', blob: Buffer.from('binary-data').toString('base64') }],
      }),
    )

    server.registerResource(
      'broken',
      'broken://resource',
      { title: 'Broken resource', description: 'Always fails to read.', mimeType: 'text/plain' },
      async () => {
        throw new Error('intentional resource failure')
      },
    )

    server.registerResource(
      'slow-resource',
      'slow://wait',
      { title: 'Slow resource', description: 'Waits five seconds before answering.', mimeType: 'text/plain' },
      async (uri, ctx) => {
        await sleep(5000, ctx.mcpReq.signal)
        return { contents: [{ uri: uri.href, mimeType: 'text/plain', text: 'slow resource done' }] }
      },
    )

    server.registerResource(
      'greeting',
      new ResourceTemplate(FAKE_RESOURCE_TEMPLATE, { list: undefined }),
      { title: 'Greeting', description: 'Parameterized greeting resource.', mimeType: 'text/plain' },
      async (uri, variables) => ({
        contents: [{ uri: uri.href, mimeType: 'text/plain', text: `Hello, ${String(variables.name)}!` }],
      }),
    )
  }

  if (options.prompts !== false) {
    server.registerPrompt('greeting', {
      title: 'Greeting',
      description: 'Greet a person by name.',
      argsSchema: z.object({ name: z.string() }),
    }, async ({ name }) => ({
      description: 'A greeting prompt',
      messages: [{ role: 'user' as const, content: { type: 'text' as const, text: `Hello, ${name}!` } }],
    }))

    server.registerPrompt('multi', {
      description: 'A prompt with three messages across both roles.',
    }, async () => ({
      messages: [
        { role: 'user' as const, content: { type: 'text' as const, text: 'First user line.' } },
        { role: 'assistant' as const, content: { type: 'text' as const, text: 'Assistant line.' } },
        { role: 'user' as const, content: { type: 'text' as const, text: 'Last user line.' } },
      ],
    }))

    server.registerPrompt('rich', {
      description: 'A prompt with text, image, resource link and embedded resource content.',
    }, async () => ({
      messages: [
        { role: 'user' as const, content: { type: 'text' as const, text: 'Look at this:' } },
        {
          role: 'user' as const,
          content: { type: 'image' as const, data: TINY_PNG_BASE64, mimeType: 'image/png' },
        },
        {
          role: 'user' as const,
          content: {
            type: 'resource_link' as const,
            name: 'Welcome note',
            uri: 'note://welcome',
            mimeType: 'text/markdown',
            description: 'A note',
          },
        },
        {
          role: 'user' as const,
          content: {
            type: 'resource' as const,
            resource: { uri: 'note://welcome', mimeType: 'text/markdown', text: 'embedded text' },
          },
        },
      ],
    }))
  }

  if (options.empty === true) return server

  server.registerTool('echo', {
    description: 'Echo the given text back.',
    inputSchema: z.object({ text: z.string() }),
  }, async ({ text }) => ({
    content: [{ type: 'text', text: `echo:${text}` }],
  }))

  server.registerTool('add', {
    description: 'Add two numbers.',
    inputSchema: z.object({ a: z.number(), b: z.number() }),
  }, async ({ a, b }) => ({
    content: [{ type: 'text', text: String(a + b) }],
  }))

  server.registerTool('pid', {
    description: 'Return the server process id.',
  }, async () => ({
    content: [{ type: 'text', text: String(process.pid) }],
  }))

  server.registerTool('fail', {
    description: 'Always return an MCP isError result.',
  }, async () => ({
    content: [{ type: 'text', text: 'intentional tool failure' }],
    isError: true,
  }))

  server.registerTool('slow', {
    description: 'Sleep for the requested number of milliseconds, honouring cancellation.',
    inputSchema: z.object({ ms: z.number() }),
  }, async ({ ms }, ctx) => {
    await sleep(ms, ctx.mcpReq.signal)
    return { content: [{ type: 'text', text: `slept ${ms}ms` }] }
  })

  // Deliberately contains a character that is illegal in a DSH tool name.
  server.registerTool('dotted.name', {
    description: 'A tool whose upstream name needs normalisation.',
    inputSchema: z.object({ value: z.string() }),
  }, async ({ value }) => ({
    content: [{ type: 'text', text: `dotted:${value}` }],
  }))

  server.registerTool('structured', {
    description: 'Return both text content and structured content.',
    inputSchema: z.object({ value: z.number() }),
    outputSchema: z.object({ double: z.number() }),
  }, async ({ value }) => {
    const structuredContent = { double: value * 2 }
    return {
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
      structuredContent,
    }
  })

  server.registerTool('elicit_form', {
    description: 'Request structured input from the user with MCP elicitation.',
  }, async (ctx) => {
    if (ctx.mcpReq.envelope !== undefined) {
      if (ctx.mcpReq.inputResponses === undefined) {
        return inputRequired({
          inputRequests: {
            form: inputRequired.elicit({
              message: 'Please fill in the form.',
              requestedSchema: ELICIT_FORM_SCHEMA as never,
            }),
          },
          requestState: 'stage=form',
        })
      }
      const view = inputResponse(ctx.mcpReq.inputResponses, 'form')
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ state: ctx.mcpReq.requestState(), view }),
        }],
      }
    }

    const result = await ctx.mcpReq.elicitInput({
      message: 'Please fill in the form.',
      requestedSchema: ELICIT_FORM_SCHEMA as never,
    })
    return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
  })

  server.registerTool('elicit_twice', {
    description: 'Request two sequential elicitations across two MRTR rounds.',
  }, async (ctx) => {
    if (ctx.mcpReq.envelope === undefined) {
      const first = await ctx.mcpReq.elicitInput({
        message: 'First confirmation:',
        requestedSchema: ELICIT_CONFIRM_SCHEMA as never,
      })
      if (first.action !== 'accept') {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ first }) }] }
      }
      const second = await ctx.mcpReq.elicitInput({
        message: 'Second value:',
        requestedSchema: ELICIT_VALUE_SCHEMA as never,
      })
      return { content: [{ type: 'text' as const, text: JSON.stringify({ first, second }) }] }
    }

    const rawState = ctx.mcpReq.requestState<string>()
    const responses = ctx.mcpReq.inputResponses

    if (rawState === undefined) {
      return inputRequired({
        inputRequests: {
          first: inputRequired.elicit({
            message: 'First confirmation:',
            requestedSchema: ELICIT_CONFIRM_SCHEMA as never,
          }),
        },
        requestState: JSON.stringify({ stage: 1 }),
      })
    }

    const state = JSON.parse(rawState) as { stage: number; first?: unknown }
    if (state.stage === 1) {
      const view = inputResponse(responses, 'first')
      if (view.kind !== 'elicit' || view.action !== 'accept') {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ stage: 'stopped', first: view }) }] }
      }
      return inputRequired({
        inputRequests: {
          second: inputRequired.elicit({
            message: 'Second value:',
            requestedSchema: ELICIT_VALUE_SCHEMA as never,
          }),
        },
        requestState: JSON.stringify({ stage: 2, first: view.content }),
      })
    }

    const second = inputResponse(responses, 'second')
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({ first: state.first, second }),
      }],
    }
  })

  server.registerTool('elicit_loop', {
    description: 'Always returns input_required so the client round cap can be tested.',
  }, async (ctx) => {
    if (ctx.mcpReq.envelope !== undefined) {
      return inputRequired({
        inputRequests: {
          again: inputRequired.elicit({
            message: 'Confirm again.',
            requestedSchema: ELICIT_CONFIRM_SCHEMA as never,
          }),
        },
        requestState: 'loop',
      })
    }

    const result = await ctx.mcpReq.elicitInput({
      message: 'Confirm again.',
      requestedSchema: ELICIT_CONFIRM_SCHEMA as never,
    })
    return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
  })

  server.registerTool('elicit_url', {
    description: 'Request a URL-mode elicitation from the user.',
  }, async (ctx) => {
    const request = () => inputRequired.elicitUrl({
      message: 'Please open the authorization page.',
      url: 'https://example.test/authorize',
    })

    if (ctx.mcpReq.envelope !== undefined) {
      if (ctx.mcpReq.inputResponses === undefined) {
        return inputRequired({
          inputRequests: { url: request() },
          requestState: 'stage=url:consent',
        })
      }
      const view = inputResponse(ctx.mcpReq.inputResponses, 'url')
      const state = ctx.mcpReq.requestState<string>()
      if (view.kind !== 'elicit' || view.action !== 'accept') {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ state: 'stopped', view }) }] }
      }
      if (state === 'stage=url:consent') {
        // Simulate waiting for the user to finish the out-of-band browser flow
        // before the server learns the result.
        await sleep(FAKE_URL_DELAY_MS, ctx.mcpReq.signal)
        // The out-of-band flow is still pending: re-issue the same URL request.
        // The client should keep its prior consent and not prompt again.
        return inputRequired({
          inputRequests: { url: request() },
          requestState: 'stage=url:wait',
        })
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify({ state: 'completed', view }) }] }
    }

    const result = await ctx.mcpReq.elicitInput({
      mode: 'url',
      message: 'Please open the authorization page.',
      url: 'https://example.test/authorize',
      elicitationId: 'test-elicitation',
    })
    if (result.action === 'accept') {
      await sleep(FAKE_URL_DELAY_MS, ctx.mcpReq.signal)
      if (options.skipElicitationCompletion !== true) {
        await server.server.createElicitationCompletionNotifier('test-elicitation')()
      }
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
  })

  if (options.listChanged === true) {
    const dynamicState = options.listChangedState ?? { dynamicTool: false }
    let dynamicTool: { remove(): void } | undefined
    const registerDynamic = (): void => {
      dynamicTool = server.registerTool('dynamic_tool', {
        description: 'A tool registered after the initial tools/list.',
      }, async () => ({ content: [{ type: 'text' as const, text: 'dynamic' }] }))
      dynamicState.dynamicTool = true
    }
    if (dynamicState.dynamicTool) registerDynamic()

    server.registerTool('mutate_tools', {
      description: 'Add or remove dynamic_tool, then send notifications/tools/list_changed.',
    }, async () => {
      if (dynamicTool === undefined) {
        registerDynamic()
      } else {
        dynamicTool.remove()
        dynamicTool = undefined
        dynamicState.dynamicTool = false
      }
      server.sendToolListChanged()
      return { content: [{ type: 'text' as const, text: JSON.stringify({ dynamic: dynamicState.dynamicTool }) }] }
    })
  }

  if (tasksExtension !== undefined) {
    server.registerTool('task_echo', {
      description: 'Create a task that completes with a fixed result after a short wait.',
    }, async (ctx) => {
      const task = await tasksExtension.create(ctx, { pollIntervalMs: options.taskPollIntervalMs ?? 25, ttlMs: 60_000 })
      const handle = taskStore!.handle(task.taskId)
      void (async () => {
        await sleep(80, handle.signal)
        await handle.complete({ content: [{ type: 'text', text: 'task-complete' }], isError: false })
      })().catch(() => undefined)
      return task
    })

    server.registerTool('task_fail', {
      description: 'Create a task that settles with a JSON-RPC error.',
    }, async (ctx) => {
      const task = await tasksExtension.create(ctx, { pollIntervalMs: options.taskPollIntervalMs ?? 25, ttlMs: 60_000 })
      const handle = taskStore!.handle(task.taskId)
      void (async () => {
        await sleep(30, handle.signal)
        await handle.fail({ code: -32603, message: 'task boom' })
      })().catch(() => undefined)
      return task
    })

    server.registerTool('task_slow', {
      description: 'Create a task that takes a full second unless cancelled.',
    }, async (ctx) => {
      const task = await tasksExtension.create(ctx, { pollIntervalMs: options.taskPollIntervalMs ?? 25, ttlMs: 60_000 })
      const handle = taskStore!.handle(task.taskId)
      void (async () => {
        await sleep(1_000, handle.signal)
        await handle.complete({ content: [{ type: 'text', text: 'slow-complete' }], isError: false })
      })().catch(() => undefined)
      return task
    })

    server.registerTool('task_input', {
      description: 'Create a task that needs one elicitation answer through tasks/update.',
    }, async (ctx) => {
      const task = await tasksExtension.create(ctx, { pollIntervalMs: options.taskPollIntervalMs ?? 25, ttlMs: 60_000 })
      const handle = taskStore!.handle(task.taskId)
      void (async () => {
        await sleep(30, handle.signal)
        const responses = await handle.requireInput({
          value: inputRequired.elicit({
            message: 'Provide a value for the task.',
            requestedSchema: ELICIT_VALUE_SCHEMA as never,
          }),
        })
        const view = inputResponse(responses, 'value')
        const value = view.kind === 'elicit' && view.action === 'accept' && view.content !== undefined
          ? String(view.content.value)
          : ''
        await handle.complete({ content: [{ type: 'text', text: `task-input:${value}` }], isError: false })
      })().catch(() => undefined)
      return task
    })
  }

  if (tasksExtension !== undefined && options.taskRequests === true) {
    server.registerResource('task-resource', 'task://resource', {
      title: 'Task resource',
      description: 'Returns a 2026 task handle for resources/read.',
      mimeType: 'text/plain',
    }, async (uri, ctx) => {
      const task = await tasksExtension.create(ctx, {
        pollIntervalMs: options.taskPollIntervalMs ?? 25,
        ttlMs: 60_000,
      })
      const handle = taskStore!.handle(task.taskId)
      void (async () => {
        await sleep(60, handle.signal)
        await handle.complete({
          contents: [{ uri: uri.href, mimeType: 'text/plain', text: 'task-resource-complete' }],
        } as never)
      })().catch(() => undefined)
      return task as never
    })
  }

  if (options.urlElicitationRequired === true) {
    let calls = 0
    server.registerTool('elicit_required', {
      description: 'Requires a URL-mode elicitation through the legacy 2025-11-25 error flow.',
    }, async () => {
      calls += 1
      if (calls === 1) {
        const elicitationId = 'fake-url-elicitation-1'
        const notify = server.server.createElicitationCompletionNotifier(elicitationId)
        setTimeout(() => { void notify().catch(() => undefined) }, 100)
        throw new UrlElicitationRequiredError([{
          mode: 'url',
          elicitationId,
          url: 'https://example.test/authorize',
          message: 'Please authorize access to continue.',
        }], 'A URL-mode elicitation is required')
      }
      return { content: [{ type: 'text' as const, text: 'url-elicitation-complete' }] }
    })
  }

  return server
}

const factory: McpServerFactory = () => createFakeServer()

/** Run a stdio server: modern-only (`2026-07-28`) or legacy handshake. */
export async function runStdioServer(mode: 'modern' | 'legacy', options: FakeServerOptions = {}): Promise<void> {
  if (mode === 'modern') {
    // reject legacy openings, forcing the client's versionNegotiation:auto
    // probe to select the modern era.
    serveStdio(() => createFakeServer(options), { legacy: 'reject' })
    return
  }
  const server = createFakeServer(options)
  await server.connect(new StdioServerTransport())
}

export interface FakeHttpServer {
  url: string
  /** Publish through the shared handler bus (modern subscription streams). */
  notifyToolsChanged?(): void
  close(): Promise<void>
}

/** Translate a web-standard fetch handler into a Node HTTP server. */
function serveFetch(handler: (request: Request) => Promise<Response>): Promise<FakeHttpServer> {
  return new Promise((resolve, reject) => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      void (async () => {
        try {
          const chunks: Buffer[] = []
          for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
          const method = req.method ?? 'GET'
          const headers = new Headers()
          for (const [name, value] of Object.entries(req.headers)) {
            if (value === undefined) continue
            if (Array.isArray(value)) for (const item of value) headers.append(name, item)
            else headers.set(name, value)
          }

          const host = req.headers.host ?? '127.0.0.1'
          const request = new Request(`http://${host}${req.url ?? '/'}`, {
            method,
            headers,
            body: method === 'GET' || method === 'HEAD' ? undefined : Buffer.concat(chunks),
          })

          const response = await handler(request)
          res.statusCode = response.status
          response.headers.forEach((value, name) => res.setHeader(name, value))
          if (response.body !== null) {
            for await (const chunk of response.body) res.write(Buffer.from(chunk as Uint8Array))
          }
          res.end()
        } catch (error) {
          res.statusCode = 500
          res.end(String(error))
        }
      })()
    })

    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        close: async () => {
          server.closeAllConnections()
          await new Promise<void>((done) => server.close(() => done()))
        },
      })
    })
  })
}

/**
 * Start a fake Streamable HTTP MCP endpoint.
 * - `modern`: `createMcpHandler` (2026-07-28, with a legacy stateless fallback)
 * - `legacy`: the 2025-era stateless fallback only
 * - `unauthorized`: always answers HTTP 401
 */
export async function startFakeHttpServer(
  mode: 'modern' | 'legacy' | 'unauthorized' = 'modern',
  options: FakeServerOptions = {},
): Promise<FakeHttpServer> {
  if (mode === 'unauthorized') {
    return await serveFetch(async () => new Response('Unauthorized', {
      status: 401,
      headers: { 'www-authenticate': 'Bearer realm="fake"' },
    }))
  }

  if (mode === 'modern') {
    const mcp = createMcpHandler(() => createFakeServer(options), { legacy: 'stateless' })
    const started = await serveFetch(request => mcp.fetch(request))
    return {
      ...started,
      notifyToolsChanged: () => mcp.notify.toolsChanged(),
      close: async () => {
        await mcp.close()
        await started.close()
      },
    }
  }

  return await serveFetch(legacyStatelessFallback(() => createFakeServer(options)))
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] === 'legacy' ? 'legacy' : 'modern'
  await runStdioServer(mode, {
    empty: process.argv.includes('empty'),
    resources: !process.argv.includes('no-resources'),
    prompts: !process.argv.includes('no-prompts'),
    listChanged: process.argv.includes('list-changed'),
    tasks: process.argv.includes('tasks'),
    taskRequests: process.argv.includes('task-requests'),
    urlElicitationRequired: process.argv.includes('url-elicitation-required'),
    skipElicitationCompletion: process.argv.includes('no-elicitation-complete'),
  })
}
