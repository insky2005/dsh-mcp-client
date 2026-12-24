// Minimal dependency-free (apart from the MCP SDK) stdio server for Core smoke tests.
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

serveStdio(() => {
  const server = new McpServer({ name: 'core-test-server', version: '1.0.0' })
  server.registerTool('echo', {
    description: 'Echo text',
    inputSchema: { text: z.string() },
  }, async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }))
  server.registerTool('sha', {
    description: 'Hash text',
    inputSchema: { text: z.string() },
  }, async ({ text }) => ({ content: [{ type: 'text', text: text.toUpperCase() }] }))
  return server
})
