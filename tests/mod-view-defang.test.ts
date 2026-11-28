import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

// Runs the vendored model against the vendored shared cases, so the copy is
// proven to behave (the drift test only proves it is unchanged).
const VENDORED = resolve(__dirname, '../src/renderer/mod-view')
const cases: { fn: 'defang' | 'backstop'; name: string; in: string; out: string }[] = JSON.parse(
  readFileSync(resolve(__dirname, 'fixtures/mod-view/defang-cases.json'), 'utf-8')
)
const M = createRequire(__filename)(resolve(VENDORED, 'model.js')) as {
  defang(s: string | null): string | null
  defangUrls(s: string | null): string | null
  setTlds(text: string): void
}
M.setTlds(readFileSync(resolve(VENDORED, 'tlds.txt'), 'utf-8'))

describe('vendored mod-view defang against the shared cases', () => {
  for (const c of cases) {
    const fn = c.fn === 'defang' ? M.defang : M.defangUrls
    it(`${c.fn}: ${c.name}`, () => {
      expect(fn(c.in)).toBe(c.out)
      expect(fn(c.out)).toBe(c.out)
    })
  }
  it('passes null through', () => expect(M.defang(null)).toBeNull())
})
