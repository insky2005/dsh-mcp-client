#!/usr/bin/env node
// Point the @insky2005/mcp-client-core pnpm override of a DSH profile at a local core tarball.
// 用法：node scripts/set-profile-core-override.mjs <profile> <absolute-core-tgz>
// 读取 $DSH_HOME/profiles/<profile>/pnpm-workspace.yaml（DSH_HOME 缺省 ~/.dsh），
// 写入 overrides['@insky2005/mcp-client-core'] = file:<tgz>，保留文件其余内容。
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseDocument } from 'yaml'

const [profile, coreTgz] = process.argv.slice(2)
if (!profile || !coreTgz) {
  console.error('usage: node scripts/set-profile-core-override.mjs <profile> <absolute-core-tgz>')
  process.exit(1)
}
const home = process.env.DSH_HOME ?? path.join(homedir(), '.dsh')
const file = path.join(home, 'profiles', profile, 'pnpm-workspace.yaml')
const doc = parseDocument(readFileSync(file, 'utf8'))
doc.setIn(['overrides', '@insky2005/mcp-client-core'], `file:${coreTgz}`)
writeFileSync(file, String(doc))
console.log(`updated ${file}`)
