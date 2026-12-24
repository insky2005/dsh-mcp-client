// Release-boundary check: install only the core tarball into an empty directory
// and verify that a plain Node host can start, list and call tools, then stop.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = mkdtempSync(path.join(tmpdir(), 'mcp-client-core-install-'))
const npmEnv = { ...process.env, npm_config_cache: path.join(temp, '.npm-cache') }
try {
  execFileSync('npm', ['run', 'build', '--workspace', '@insky2005/mcp-client-core'], { cwd: root, stdio: 'inherit', env: npmEnv })
  execFileSync('npm', ['pack', '--workspace', '@insky2005/mcp-client-core', '--pack-destination', temp], { cwd: root, stdio: 'pipe', env: npmEnv })
  const tarball = readdirSync(temp).find(name => name.endsWith('.tgz'))
  if (tarball === undefined) throw new Error('core tarball was not produced')
  writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ name: 'core-consumer-smoke', private: true, type: 'module' }))
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', path.join(temp, tarball)], { cwd: temp, stdio: 'pipe', env: npmEnv })
  const installed = path.join(temp, 'node_modules', '@insky2005', 'mcp-client-core')
  if (!existsSync(installed)) throw new Error('installed core package not found')
  if (existsSync(path.join(temp, 'node_modules', '@deepseek-ai'))) throw new Error('DSH package appeared in the core-only install')
  if (existsSync(path.join(temp, 'node_modules', '@insky2005', 'dsh-mcp-client'))) throw new Error('DSH adapter appeared in the core-only install')
  const pkg = JSON.parse(readFileSync(path.join(installed, 'package.json'), 'utf8'))
  if (Object.keys(pkg.dependencies ?? {}).some(name => name.startsWith('@deepseek-ai/'))) throw new Error('core declares a DSH dependency')
  // The fixture server is test tooling, not a host package. It is the only
  // extra package installed after the core-only dependency check.
  execFileSync('npm', ['install', '--no-save', '--ignore-scripts', '--no-audit', '--no-fund', '@modelcontextprotocol/server@2.6.0'], { cwd: temp, stdio: 'pipe', env: npmEnv })
  cpSync(path.join(root, 'packages/mcp-client-core/test/fixtures/echo-server.mjs'), path.join(temp, 'echo-server.mjs'))
  writeFileSync(path.join(temp, 'smoke.mjs'), [
    "import { createMcpClient } from '@insky2005/mcp-client-core'",
    "const client = createMcpClient({ servers: { demo: {",
    "  transport: 'stdio', command: process.execPath, args: [new URL('./echo-server.mjs', import.meta.url).pathname], env: {},",
    "  reconnect: { enabled: false, initialDelayMs: 100, maxDelayMs: 1000, maxAttempts: 1 },",
    "  toolCallTimeoutMs: 5000, elicitationTimeoutMs: 5000, elicitationQuestionTimeoutMs: 1000,",
    "} } })",
    "await client.start()",
    "const names = client.listTools('demo').map(t => t.name).sort()",
    "if (JSON.stringify(names) !== JSON.stringify(['echo', 'sha'])) throw new Error('unexpected tools: ' + JSON.stringify(names))",
    "const result = await client.callTool('demo', 'echo', { text: 'packed' })",
    "if (result.content?.[0]?.text !== 'echo:packed') throw new Error('unexpected result')",
    "await client.stop()",
    "console.log('core-only install: start/list/call/stop ok')",
  ].join('\n'))
  execFileSync(process.execPath, [path.join(temp, 'smoke.mjs')], { cwd: temp, stdio: 'inherit' })
  console.log('core-only tarball acceptance: ok')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
