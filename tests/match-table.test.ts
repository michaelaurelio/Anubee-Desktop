import { describe, it, expect, afterEach, vi } from 'vitest'
import { resolve } from 'node:path'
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
