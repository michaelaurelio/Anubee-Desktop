// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { createRunView } from '../src/renderer/run-view'
import { readModViewAssets, resolveAnubeeDir } from '../src/main/anubee-dir'
import type { ModRunPayload } from '../src/shared/mod-run-types'

const ANUBEE_DIR = resolveAnubeeDir()!
const V = resolve(ANUBEE_DIR, 'tools/mod-view')
const ASSETS = readModViewAssets(ANUBEE_DIR)
const FX = resolve(__dirname, 'fixtures/mod-view')
const req = createRequire(__filename)
const M = req(resolve(V, 'model.js')) as Record<string, (...a: unknown[]) => unknown>
req(resolve(V, 'render.js'))
const text = (p: string): string => readFileSync(p, 'utf-8')
const jsonl = (n: string): object[] => text(resolve(FX, n)).split('\n').filter(l => l.trim()).map(l => JSON.parse(l))

// Input assembled the way Anubee's build_html embeds it.
function direct(p: ModRunPayload): string {
  const records = p.records as object[]
  const profile = p.profile ?? {}
  const pkg = M.inferPackage(records)
  const input = {
    records, pkg, marksText: p.marksText, profile,
    templates: JSON.parse(text(resolve(V, 'templates.json'))),
    meta: p.meta, badging: p.badging, staticApk: null,
    hidden: (M.findings(records, profile, pkg) as { hidden: unknown }).hidden,
    tlds: text(resolve(V, 'tlds.txt')),
    neverHide: text(resolve(V, 'never-hide.json')),
  }
  return M.renderView(M.buildView(input)) as string
}

const base = (): Omit<ModRunPayload, 'records'> => ({
  runPath: '/r/run.jsonl', skippedLines: 0, marksText: text(resolve(FX, 'sample-run.marks')),
  meta: JSON.parse(text(resolve(FX, 'meta-basic.expected.json'))),
  badging: JSON.parse(text(resolve(FX, 'badging-basic.expected.json'))),
  profile: JSON.parse(text(resolve(FX, 'profile.json'))),
  profileSource: 'next to the run', profilePath: '/r/profile.json', sidecarsFound: [], notes: [],
})

const cases: [string, Partial<ModRunPayload>][] = [
  ['sample-run.jsonl', {}],
  ['sample-run.jsonl', { profile: null, profileSource: 'none', profilePath: null }],
  ['sample-run.jsonl', { marksText: null, meta: null, badging: null }],
  ['degraded.jsonl', {}],
  ['fork-helper.jsonl', { marksText: null }],
  ['no-marks.jsonl', { marksText: null }],
]

describe('run view parity with the vendored view', () => {
  it.each(cases)('%s %j renders byte-equal to renderView(buildView(input))', (file, over) => {
    const host = document.createElement('div'); document.body.appendChild(host)
    const view = createRunView(host, { chooseProfile: vi.fn(), reload: vi.fn(), copy: vi.fn(), openExternal: vi.fn(), open: vi.fn(), onError: vi.fn() }, ASSETS)
    const p: ModRunPayload = { ...base(), records: jsonl(file), ...over }
    view.show(p)
    const root = host.querySelector('.run-panel')!.shadowRoot!
    const holder = document.createElement('div')
    holder.innerHTML = root.innerHTML
    holder.querySelectorAll('style').forEach(s => s.remove())
    // innerHTML of a fragment parse round-trips, so compare to the same parse of the direct string
    const expected = document.createElement('div'); expected.innerHTML = direct(p)
    expect(holder.innerHTML).toBe(expected.innerHTML)
    expect(holder.innerHTML.length).toBeGreaterThan(500)
  })
})
