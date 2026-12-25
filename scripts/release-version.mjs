#!/usr/bin/env node
// Keep both packages on one release-train version. Commands:
//   node scripts/release-version.mjs check
//   node scripts/release-version.mjs set 0.12.0
//   node scripts/release-version.mjs verify-tag v0.12.0[-beta.N]
//   node scripts/release-version.mjs prepare-dev [--dry-run]
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const corePackage = path.join(root, 'packages/mcp-client-core/package.json')
const dshPackage = path.join(root, 'packages/dsh-mcp-client/package.json')
const lockFile = path.join(root, 'package-lock.json')
const coreVersionFile = path.join(root, 'packages/mcp-client-core/src/version.ts')
const dshVersionFile = path.join(root, 'packages/dsh-mcp-client/src/version.ts')
const CORE_NAME = '@insky2005/mcp-client-core'

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

function fail(message) { console.error(message); process.exit(1) }
function readJson(file) { return JSON.parse(readFileSync(file, 'utf8')) }
function writeJson(file, value) { writeFileSync(file, JSON.stringify(value, null, 2) + '\n') }
function currentVersion() { const version = readJson(corePackage).version; if (!semver.test(version)) fail(`invalid package version: ${version}`); return version }

function problems(version) {
  if (!semver.test(version)) return [`invalid release version: ${version}`]
  const core = readJson(corePackage), dsh = readJson(dshPackage), lock = readJson(lockFile)
  const problems = []
  if (core.version !== version) problems.push(`${CORE_NAME}: ${core.version} != ${version}`)
  if (dsh.version !== version) problems.push(`@insky2005/dsh-mcp-client: ${dsh.version} != ${version}`)
  if (dsh.dependencies?.[CORE_NAME] !== version) problems.push(`DSH dependency on core: ${dsh.dependencies?.[CORE_NAME]} != ${version}`)
  const coreLock = lock.packages?.['packages/mcp-client-core']
  const dshLock = lock.packages?.['packages/dsh-mcp-client']
  if (coreLock?.version !== version) problems.push(`lock core: ${coreLock?.version} != ${version}`)
  if (dshLock?.version !== version) problems.push(`lock DSH: ${dshLock?.version} != ${version}`)
  if (dshLock?.dependencies?.[CORE_NAME] !== version) problems.push(`lock DSH dependency on core: ${dshLock?.dependencies?.[CORE_NAME]} != ${version}`)
  const coreSource = readFileSync(coreVersionFile, 'utf8')
  const dshSource = readFileSync(dshVersionFile, 'utf8')
  if (!coreSource.includes(`CORE_VERSION = '${version}'`)) problems.push('core src/version.ts is out of sync')
  if (!dshSource.includes(`CLIENT_VERSION = '${version}'`)) problems.push('DSH src/version.ts is out of sync')
  return problems
}

function check(version) {
  const issues = problems(version)
  if (issues.length > 0) fail(`release version is inconsistent:\n  - ${issues.join('\n  - ')}`)
}

function set(version) {
  if (!semver.test(version)) fail(`usage: node scripts/release-version.mjs set <x.y.z[-pre.n]>`)
  const core = readJson(corePackage), dsh = readJson(dshPackage), lock = readJson(lockFile)
  core.version = version
  dsh.version = version
  dsh.dependencies = { ...dsh.dependencies, [CORE_NAME]: version }
  lock.packages['packages/mcp-client-core'].version = version
  lock.packages['packages/dsh-mcp-client'].version = version
  lock.packages['packages/dsh-mcp-client'].dependencies = {
    ...lock.packages['packages/dsh-mcp-client'].dependencies,
    [CORE_NAME]: version,
  }
  writeJson(corePackage, core)
  writeJson(dshPackage, dsh)
  writeJson(lockFile, lock)
  writeFileSync(coreVersionFile, readFileSync(coreVersionFile, 'utf8').replace(/export const CORE_VERSION = '[^']+'/, `export const CORE_VERSION = '${version}'`))
  writeFileSync(dshVersionFile, readFileSync(dshVersionFile, 'utf8').replace(/export const CLIENT_VERSION = '[^']+'/, `export const CLIENT_VERSION = '${version}'`))
  check(version)
  console.log(version)
}

function verifyTag(tag) {
  const version = String(tag).replace(/^v/, '')
  if (!semver.test(version)) fail(`invalid release tag: ${tag}`)
  const pre = semver.exec(version)?.[4]
  let distTag = 'latest'
  if (pre !== undefined) {
    if (!/^beta\.[1-9]\d*$/.test(pre)) fail(`unsupported pre-release tag: ${tag} (use x.y.z-beta.N)`)
    distTag = 'beta'
  }
  // The committed version is the next stable target (for example 0.12.0).
  // A beta tag derives its exact version in CI instead of recording a second
  // version-only commit. Exact-version commits from older releases still work.
  const base = pre === undefined ? version : version.slice(0, -(pre.length + 1))
  const accepted = pre === undefined ? [version] : [base, version]
  if (!accepted.some(candidate => problems(candidate).length === 0)) {
    const details = problems(base)
    fail(`release version is inconsistent with ${tag}; expected committed target ${base}`
      + `${pre === undefined ? '' : ` or exact ${version}`}:\n  - ${details.join('\n  - ')}`)
  }
  console.log(distTag)
}

function prepareDev(dryRun) {
  const version = currentVersion()
  if (semver.exec(version)?.[4] !== undefined) fail('prepare-dev needs a stable target version in package.json; do not snapshot a beta manifest')
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '')
  const run = process.env.GITHUB_RUN_NUMBER ?? String(Math.floor(Date.now() / 1000))
  const attempt = process.env.GITHUB_RUN_ATTEMPT ?? '1'
  const devVersion = `${version}-dev.${date}.${run}.${attempt}`
  if (!semver.test(devVersion)) fail(`generated invalid dev version: ${devVersion}`)
  if (dryRun) console.log(devVersion)
  else set(devVersion)
}

const [command = 'check', ...args] = process.argv.slice(2)
if (command === 'check') { check(currentVersion()); console.log(currentVersion()) }
else if (command === 'set') set(args[0] ?? '')
else if (command === 'verify-tag') verifyTag(args[0] ?? '')
else if (command === 'prepare-dev') prepareDev(args.includes('--dry-run'))
else fail('usage: release-version.mjs check | set <version> | verify-tag <tag> | prepare-dev [--dry-run]')
