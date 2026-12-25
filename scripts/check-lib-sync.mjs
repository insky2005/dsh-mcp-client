// Fail when a rebuild leaves tracked compiled output under packages/*/lib
// different from what is committed. Run after `npm run build` (the root
// `npm run check:lib` script does both).
import { execFileSync } from 'node:child_process'

const paths = ['packages/mcp-client-core/lib', 'packages/dsh-mcp-client/lib']
let status
try {
  status = execFileSync('git', ['status', '--porcelain', '--', ...paths], { encoding: 'utf8' })
} catch (error) {
  console.error('check-lib-sync: could not run git status:', error instanceof Error ? error.message : String(error))
  process.exit(2)
}

if (status.trim() === '') {
  console.log('check-lib-sync: compiled lib matches src')
  process.exit(0)
}

console.error('check-lib-sync: compiled lib is out of sync with src after build.')
console.error(status.trimEnd())
console.error('Run `npm run build` and commit the updated lib files.')
process.exit(1)
