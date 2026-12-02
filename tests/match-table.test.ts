import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { GraphStore } from '../src/main/graph-store'
import { rulesFingerprint } from '../src/main/match-table'
import {
  aggregate, applyMinOccurrences, compileWhere, matchSequences, resolveRules, BUILTIN_RULES,
  type Rule, type RuleScope, type Suggestion,
} from '../src/shared/rasp-heuristics'
import type { SyscallEvent } from '@shared/events'

const REAL = resolve(__dirname, 'fixtures/detector_snap.jsonl')
const EMPTY: RuleScope = { rules: [], enabledOverrides: {} }
const BUILTINS = (): Rule[] => resolveRules(BUILTIN_RULES, EMPTY, EMPTY).filter(r => r.enabled)

// The pre-table implementation, kept here as the reference the table must equal.
async function legacySuggest(store: GraphStore, runId: number, rules: Rule[]): Promise<Suggestion[]> {
  const effective = rules.filter(r => r.enabled)
  const rows = await store.raw(
    `SELECT to_json(ev) AS js FROM ev WHERE run_id = ${runId} AND type = 'syscall' AND span IS NULL
     AND (${compileWhere(effective)}) ORDER BY id`,
  )
  const events = rows.map(r => {
    const { run_id: _drop, ...ev } = JSON.parse(r.js as string)
    return ev as SyscallEvent
  })
  const { hits } = matchSequences(effective, events, undefined, { paths: store.modulePaths(runId) })
  return aggregate(applyMinOccurrences(hits, effective))
}

let stores: GraphStore[] = []
async function load(opts: { suggestPage?: number } = {}): Promise<{ store: GraphStore; runId: number }> {
  const store = new GraphStore(opts)
  stores.push(store)
  const { runId } = await store.ingest(REAL)
  return { store, runId }
}

afterEach(async () => {
  for (const s of stores) await s.close()
  stores = []
  vi.restoreAllMocks()
})

describe('match table behind suggest()', () => {
  it('suggest over the table equals the legacy scan on the real fixture', async () => {
    const { store, runId } = await load()
    const rules = BUILTINS()
    const got = await store.suggest(runId, rules)
    expect(got.length).toBeGreaterThan(0)
    expect(got).toEqual(await legacySuggest(store, runId, rules))
  })

  it('suggest equals the legacy scan when candidates span several pages', async () => {
    const { store, runId } = await load({ suggestPage: 200 })
    const rules = BUILTINS()
    const n = await store.raw(
      `SELECT count(*) AS n FROM ev WHERE run_id = ${runId} AND type = 'syscall' AND span IS NULL AND (${compileWhere(rules)})`)
    expect(Number(n[0].n)).toBeGreaterThan(400)
    expect(await store.suggest(runId, rules)).toEqual(await legacySuggest(store, runId, rules))
  }, 20_000)

  it('reuses the build for the same rules', async () => {
    const { store, runId } = await load()
    await store.suggest(runId, BUILTINS())
    await store.suggest(runId, BUILTINS())
    expect(store.matchBuilds).toBe(1)
  })

  it('shares one build between concurrent reads', async () => {
    const { store, runId } = await load()
    await Promise.all([store.suggest(runId, BUILTINS()), store.suggest(runId, BUILTINS())])
    expect(store.matchBuilds).toBe(1)
  })

  it('rebuilds when the rules change', async () => {
    const { store, runId } = await load()
    const before = await store.suggest(runId, BUILTINS())
    expect(before.some(s => s.rationale.includes(BUILTINS().find(r => r.id === 'root-paths')!.rationale))).toBe(true)
    const rules = BUILTINS().map(r => r.id === 'root-paths' ? { ...r, enabled: false } : r)
    const after = await store.suggest(runId, rules)
    expect(store.matchBuilds).toBe(2)
    expect(after).toEqual(await legacySuggest(store, runId, rules))
    expect(after).not.toEqual(before)
  })

  it('a failed build keeps no partial table', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { store, runId } = await load()
    const bad: Rule = { ...BUILTINS()[0], id: 'bad', steps: [{ syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: '(' }] }
    expect(await store.suggest(runId, [...BUILTINS(), bad])).toEqual([])
    const n = await store.raw(`SELECT count(*) AS n FROM rasp_match WHERE run_id = ${runId}`)
    expect(Number(n[0].n)).toBe(0)
    expect((await store.suggest(runId, BUILTINS())).length).toBeGreaterThan(0)
    expect(store.matchBuilds).toBe(2)
  })

  it('rulesFingerprint is stable and order-sensitive', () => {
    const a = BUILTINS()
    expect(rulesFingerprint(a)).toBe(rulesFingerprint(BUILTINS()))
    expect(rulesFingerprint(a.map((r, i) => i === 0 ? { ...r, enabled: !r.enabled } : r))).not.toBe(rulesFingerprint(a))
    expect(rulesFingerprint([...a].reverse())).not.toBe(rulesFingerprint(a))
  })
})

function fixture(lines: object[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'anubee-'))
  const p = join(dir, 'run.jsonl')
  writeFileSync(p, lines.map(l => JSON.stringify(l)).join('\n'))
  return p
}

const evA = { type: 'syscall', id: 1, pid: 100, tid: 101, syscall_nr: 56, syscall: 'openat',
  args: ['0xffffff9c', '0x0'], retval: 7, string_args: { '1': '/system/bin/su' },
  fd_args: {}, decoded_args: {}, java_stack: ['com.example.app.RootCheck.run'],
  backtrace: [{ frame: 0, addr: '0x1', symbol: 'libexample.so!check_su+0x10' }] }

describe('match evidence reads', () => {
  it('evidence totals equal every suggestion\'s occurrences', async () => {
    const { store, runId } = await load()
    const rules = BUILTINS()
    const all = await store.suggest(runId, rules)
    const index = await store.matchIndex(runId, rules)
    expect(index).toHaveLength(all.length)
    for (const s of all) {
      const page = await store.matchOccurrences(runId, rules, s.target, s.category, 0, 1)
      expect(page.total).toBe(s.occurrences)
      const pos = await store.matchPositions(runId, rules, s.target, s.category)
      expect(pos.points).toHaveLength(s.occurrences)
      const entry = index.find(e => e.target === s.target && e.category === s.category)!
      expect(entry.rules.reduce((n, r) => n + r.occurrences, 0)).toBe(s.occurrences)
    }
  })

  it('excludes occurrences below a rule\'s floor', async () => {
    const bt = [{ frame: 0, addr: '0x1000', symbol: 'libc.so!__openat+0x8' },
                { frame: 1, addr: '0x2100', symbol: 'libsentinel.so!scan+0x10' }]
    const events = [1, 2, 3].map(id => ({ ...evA, id, syscall: 'openat', string_args: { '1': '/proc/self/task/9/comm' }, backtrace: bt }))
    const r: Rule = { id: 'thr', category: 'hook', confidence: 0.7, rationale: 'r', enabled: true, source: 'global',
      minOccurrences: 3, correlate: 'symbol+tid', maxGap: 50, mode: 'ordered',
      steps: [{ syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: '/comm$' }] }
    const store = new GraphStore()
    stores.push(store)
    const { runId } = await store.ingest(fixture(events))
    const at = await store.matchIndex(runId, [r])
    expect(at).toHaveLength(1)
    const four = { ...r, minOccurrences: 4 }
    expect(await store.matchIndex(runId, [four])).toEqual([])
    expect((await store.matchOccurrences(runId, [four], at[0].target, 'hook', 0, 10)).total).toBe(0)
  })

  it('pages occurrences in first-event order', async () => {
    const { store, runId } = await load()
    const rules = BUILTINS()
    const all = await store.suggest(runId, rules)
    const big = all.find(s => s.occurrences >= 4)!
    expect(big).toBeDefined()
    const a = await store.matchOccurrences(runId, rules, big.target, big.category, 0, 2)
    const b = await store.matchOccurrences(runId, rules, big.target, big.category, 2, 2)
    const ab = await store.matchOccurrences(runId, rules, big.target, big.category, 0, 4)
    expect([...a.items, ...b.items]).toEqual(ab.items)
    const firsts = ab.items.map(o => o.steps[0].eventId)
    expect(firsts).toEqual([...firsts].sort((x, y) => x - y))
    for (const o of ab.items) {
      const ids = o.steps.map(st => st.eventId)
      expect(ids).toEqual([...ids].sort((x, y) => x - y))
    }
  })

  it('eventsByIds keeps input order and skips unknown ids', async () => {
    const store = new GraphStore()
    stores.push(store)
    const { runId } = await store.ingest(fixture([1, 2, 3].map(id => ({ ...evA, id }))))
    const got = await store.eventsByIds([3, 999, 1], runId)
    expect(got.map(e => e.id)).toEqual([3, 1])
  })
})
