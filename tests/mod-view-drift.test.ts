import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

// Vendored copy of the sibling Anubee checkout's tools/mod-view. The manifest
// hashes always apply; the byte-for-byte comparison skips when the sibling is
// absent (CI without it still passes).
const VENDORED = resolve(__dirname, '../src/renderer/mod-view')
const FIXTURES = resolve(__dirname, 'fixtures/mod-view')
const SIBLING = resolve(__dirname, '../../Anubee/tools/mod-view')
const present = existsSync(SIBLING)

const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex')
const manifest = (): { anubeeCommit: string; files: Record<string, string>; fixtures: Record<string, string> } =>
  JSON.parse(readFileSync(resolve(VENDORED, 'VENDORED.json'), 'utf-8'))

describe('mod-view drift: vendored files vs VENDORED.json', () => {
  it('records the six view files and a commit', () => {
    const m = manifest()
    expect(m.anubeeCommit).toMatch(/^[0-9a-f]{40}$/)
    expect(Object.keys(m.files).sort()).toEqual(['model.js', 'never-hide.json', 'render.js', 'templates.json', 'tlds.txt', 'view.css'])
    expect(Object.keys(m.fixtures).length).toBeGreaterThan(0)
  })

  it('each vendored file matches its manifest hash', () => {
    for (const [name, h] of Object.entries(manifest().files)) expect(sha(resolve(VENDORED, name)), name).toBe(h)
  })

  it('each fixture matches its manifest hash and none is untracked by the manifest', () => {
    const m = manifest()
    for (const [name, h] of Object.entries(m.fixtures)) expect(sha(resolve(FIXTURES, name)), name).toBe(h)
    expect(readdirSync(FIXTURES).sort()).toEqual(Object.keys(m.fixtures).sort())
  })
})

describe('mod-view drift: vendored files vs the sibling Anubee checkout', () => {
  it.skipIf(!present)('view files are byte-identical', () => {
    for (const name of Object.keys(manifest().files))
      expect(readFileSync(resolve(VENDORED, name)).equals(readFileSync(resolve(SIBLING, name))), name).toBe(true)
  })

  it.skipIf(!present)('fixtures are byte-identical and complete', () => {
    const src = resolve(SIBLING, 'testdata')
    expect(readdirSync(FIXTURES).sort()).toEqual(readdirSync(src).sort())
    for (const name of readdirSync(src))
      expect(readFileSync(resolve(FIXTURES, name)).equals(readFileSync(resolve(src, name))), name).toBe(true)
  })
})
