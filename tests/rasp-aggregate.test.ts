import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  aggregate, applyMinOccurrences, foldGroups, matchSequences, resolveRules, BUILTIN_RULES,
  type MatchGroup, type RawHit, type RuleScope,
} from '../src/shared/rasp-heuristics'
import { parseJsonl, isSyscall } from '@shared/anubee-parse'
import type { SyscallEvent } from '@shared/events'

const hit = (over: Partial<RawHit> = {}): RawHit => ({
  ruleId: 'r', target: 'nat:libsentinel.so!scan', category: 'hook',
  confidence: 0.9, rationale: 'maps scan', ...over,
})

describe('aggregate', () => {
  it('keeps categories on one target apart', () => {
    const out = aggregate([hit(), hit({ category: 'root', confidence: 0.85, rationale: 'su path' })])
    expect(out).toHaveLength(2)
    expect(out.map(s => s.category).sort()).toEqual(['hook', 'root'])
  })

  it('folds hits into one row per (target, category) with no offsets', () => {
    const out = aggregate([hit(), hit(), hit({ category: 'root', confidence: 0.85, rationale: 'su path' })])
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual({ target: 'nat:libsentinel.so!scan', category: 'hook',
      confidence: 0.9, rationale: 'maps scan', occurrences: 2 })
    expect(out[0]).not.toHaveProperty('offsets')
  })
})

describe('foldGroups', () => {
  const EMPTY: RuleScope = { rules: [], enabledOverrides: {} }
  const events = (parseJsonl(readFileSync(resolve(__dirname, 'fixtures/detector_snap.jsonl'), 'utf8')).events
    .filter(isSyscall)) as SyscallEvent[]

  function groupsOf(hits: RawHit[]): MatchGroup[] {
    const m = new Map<string, MatchGroup>()
    hits.forEach((h, i) => {
      const k = `${h.ruleId}\u0000${h.target}`
      const g = m.get(k)
      if (g) g.occurrences++
      else m.set(k, { ruleId: h.ruleId, target: h.target, category: h.category, occurrences: 1, firstOcc: i })
    })
    return [...m.values()]
  }

  it('foldGroups equals aggregate(applyMinOccurrences) on the real fixture', () => {
    const base = resolveRules(BUILTIN_RULES, EMPTY, EMPTY).filter(r => r.enabled)
    const baseHits = matchSequences(base, events).hits
    // Raise the floor of a rule that has at least one pair under 3 hits, so the
    // floor really drops something.
    const small = groupsOf(baseHits).find(g => g.occurrences < 3)!
    expect(small).toBeDefined()
    const rules = base.map(r => r.id === small.ruleId ? { ...r, minOccurrences: 3 } : r)
    const hits = matchSequences(rules, events).hits
    const want = aggregate(applyMinOccurrences(hits, rules))
    expect(want.length).toBeGreaterThan(0)
    expect(foldGroups(groupsOf(hits), rules)).toEqual(want)
  })

  it('drops a group whose rule is unknown', () => {
    expect(foldGroups([{ ruleId: 'gone', target: 't', category: 'hook', occurrences: 5, firstOcc: 0 }], [])).toEqual([])
  })
})
