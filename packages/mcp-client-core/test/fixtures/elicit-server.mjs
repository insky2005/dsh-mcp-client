// Legacy-handshake stdio fixture proving the host-neutral elicitation port.
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

const server = new McpServer({ name: 'core-elicitation-server', version: '1.0.0' })
server.registerTool('ask', { description: 'Ask one question', inputSchema: { prompt: z.string() } }, async ({ prompt }, ctx) => {
  const result = await ctx.mcpReq.elicitInput({
    message: prompt,
    requestedSchema: { type: 'object', properties: { answer: { type: 'string', title: 'Answer' } }, required: ['answer'] },
  })
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})
await server.connect(new StdioServerTransport())
