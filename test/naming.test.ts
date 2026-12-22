import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { publicToolName } from '../src/naming.js'

const digest = (serverName: string, rawName: string): string =>
  createHash('sha256').update(`${serverName}\0${rawName}`).digest('hex').slice(0, 12)

describe('publicToolName', () => {
  it('keeps a legal name of at most 64 characters unchanged', () => {
    expect(publicToolName('demo', 'echo')).toBe('mcp__demo__echo')
    const raw = 'x'.repeat(56) // "mcp__s__" + 56 = 64
    expect(publicToolName('s', raw)).toHaveLength(64)
    expect(publicToolName('s', raw)).toBe(`mcp__s__${raw}`)
  })

  it('normalises illegal characters and appends the (server, raw) hash', () => {
    const name = publicToolName('demo', 'dotted.name')
    expect(name).toBe(`mcp__demo__dotted_name_${digest('demo', 'dotted.name')}`)
    expect(name).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(name.length).toBeLessThanOrEqual(64)
  })

  it('truncates overlong names to 51 chars plus "_" plus 12 hex chars', () => {
    const name = publicToolName('demo', 'y'.repeat(100))
    expect(name).toHaveLength(64)
    expect(name.endsWith(`_${digest('demo', 'y'.repeat(100))}`)).toBe(true)
    expect(name.slice(0, 51)).toBe(`mcp__demo__${'y'.repeat(100)}`.slice(0, 51))
  })

  it('hashes the server and raw name together, independent of the prefix', () => {
    expect(publicToolName('a', 'b.c')).not.toBe(publicToolName('ab', '.c'))
    expect(digest('a', 'b.c')).not.toBe(digest('b', 'a.c'))
  })

  it('keeps distinct tools distinct after normalisation', () => {
    expect(publicToolName('demo', 'a.b')).not.toBe(publicToolName('demo', 'a_b'))
  })
})
