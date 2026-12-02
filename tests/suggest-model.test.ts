import { describe, it, expect } from 'vitest'
import {
  openItems, reviewedItems, isDefaultFilter, applyOpenFilter, applyReviewedFilter, firedRules, DEFAULT_FILTER,
  type OpenItem, type ReviewedItem, type SuggestFilter,
} from '../src/renderer/suggest-model'
import type { Suggestion } from '../src/shared/rasp-heuristics'
import type { Tag, Dismissed } from '../src/shared/project-store'
import type { MatchIndexEntry } from '../src/shared/suggest-evidence'

const sug = (target: string, category: Suggestion['category'], confidence: number, occurrences: number): Suggestion =>
  ({ target, category, confidence, occurrences, rationale: 'r' })

const ALL: Suggestion[] = [
  sug('nat:libexample.so!b_check', 'root', 0.9, 4),
  sug('nat:libexample.so!a_check', 'hook', 0.5, 10),
  sug('rasp:unattributed:debugger', 'debugger', 0.7, 1),
]
const INDEX: MatchIndexEntry[] = [
  { target: ALL[0].target, category: 'root', rules: [{ ruleId: 'root-paths', occurrences: 4 }], tids: [1] },
  { target: ALL[1].target, category: 'hook', rules: [{ ruleId: 'hook-maps-open', occurrences: 7 }, { ruleId: 'root-paths', occurrences: 3 }], tids: [2, 3] },
  { target: ALL[2].target, category: 'debugger', rules: [{ ruleId: 'dbg-tracerpid', occurrences: 1 }], tids: [4] },
]

const tag = (target: string, category: Tag['category'], createdAt: string, over: Partial<Tag> = {}): Tag =>
  ({ target, category, source: 'heuristic', confidence: 0.9, rationale: 'r', createdAt, ...over })

describe('openItems', () => {
  it('openItems drops tagged and dismissed pairs', () => {
    const items = openItems(ALL, INDEX, [tag(ALL[0].target, 'root', 'T')], [{ target: ALL[2].target, category: 'debugger' }])
    expect(items.map(i => i.s.target)).toEqual([ALL[1].target])
    expect(items[0]).toMatchObject({ order: 1, tids: [2, 3] })
    expect(items[0].rules.map(r => r.ruleId)).toEqual(['hook-maps-open', 'root-paths'])
  })
})

describe('reviewedItems', () => {
  it('reviewedItems lists heuristic tags and dismissals newest first, undated last, and skips manual tags', () => {
    const tags = [
      tag(ALL[0].target, 'root', '2026-12-01T10:00:00.000Z'),
      tag('nat:libexample.so!manual', 'hook', '2026-12-02T12:00:00.000Z', { source: 'manual' }),
    ]
    const dismissed: Dismissed[] = [
      { target: ALL[1].target, category: 'hook', dismissedAt: '2026-12-02T09:00:00.000Z' },
      { target: ALL[2].target, category: 'debugger' },
    ]
    const items = reviewedItems(tags, dismissed, INDEX)
    expect(items.map(i => [i.target, i.state])).toEqual([
      [ALL[1].target, 'rejected'], [ALL[0].target, 'confirmed'], [ALL[2].target, 'rejected'],
    ])
    expect(items[0]).toMatchObject({ at: '2026-12-02T09:00:00.000Z', occurrences: 10, matched: true })
    expect(items[2].at).toBeUndefined()
  })

  it('reviewedItems marks an item no longer matched', () => {
    const items = reviewedItems([tag('nat:libexample.so!gone', 'root', 'T', { note: 'n' })], [], INDEX)
    expect(items[0]).toMatchObject({ matched: false, occurrences: 0, rules: [], tids: [], note: 'n' })
  })
})

describe('filters', () => {
  const open = (): OpenItem[] => openItems(ALL, INDEX, [], [])

  it('isDefaultFilter is false after any change, including sort direction', () => {
    expect(isDefaultFilter(DEFAULT_FILTER)).toBe(true)
    const changes: Partial<SuggestFilter>[] = [
      { categories: ['root'] }, { rules: ['root-paths'] }, { minConfidence: 5 }, { sort: 'confidence' },
      { dir: 'asc' }, { states: ['confirmed'] },
    ]
    for (const c of changes) expect(isDefaultFilter({ ...DEFAULT_FILTER, ...c }), JSON.stringify(c)).toBe(false)
  })

  it('applyOpenFilter by category, rule, min confidence, each sort', () => {
    const t = (xs: OpenItem[]): string[] => xs.map(i => i.s.target)
    expect(t(applyOpenFilter(open(), { ...DEFAULT_FILTER, categories: ['hook', 'debugger'] }))).toEqual([ALL[1].target, ALL[2].target])
    expect(t(applyOpenFilter(open(), { ...DEFAULT_FILTER, rules: ['root-paths'] }))).toEqual([ALL[0].target, ALL[1].target])
    expect(t(applyOpenFilter(open(), { ...DEFAULT_FILTER, minConfidence: 70 }))).toEqual([ALL[0].target, ALL[2].target])
    expect(t(applyOpenFilter(open(), DEFAULT_FILTER))).toEqual(ALL.map(s => s.target))
    expect(t(applyOpenFilter(open(), { ...DEFAULT_FILTER, dir: 'asc' }))).toEqual([...ALL].reverse().map(s => s.target))
    expect(t(applyOpenFilter(open(), { ...DEFAULT_FILTER, sort: 'confidence' }))).toEqual([ALL[0].target, ALL[2].target, ALL[1].target])
    expect(t(applyOpenFilter(open(), { ...DEFAULT_FILTER, sort: 'occurrences' }))).toEqual([ALL[1].target, ALL[0].target, ALL[2].target])
    // target sort uses the prose label: "nat:..." < "unattributed ..."
    expect(t(applyOpenFilter(open(), { ...DEFAULT_FILTER, sort: 'target', dir: 'asc' }))).toEqual([ALL[1].target, ALL[0].target, ALL[2].target])
  })

  it('applyReviewedFilter by state', () => {
    const items: ReviewedItem[] = reviewedItems(
      [tag(ALL[0].target, 'root', '2026-12-01T10:00:00.000Z')],
      [{ target: ALL[1].target, category: 'hook', dismissedAt: '2026-12-02T09:00:00.000Z' }], INDEX)
    expect(applyReviewedFilter(items, { ...DEFAULT_FILTER, states: ['confirmed'] }).map(i => i.state)).toEqual(['confirmed'])
    expect(applyReviewedFilter(items, DEFAULT_FILTER).map(i => i.state)).toEqual(['rejected', 'confirmed'])
  })

  it('firedRules counts suggestions per rule', () => {
    expect(firedRules(INDEX)).toEqual([
      { ruleId: 'root-paths', suggestions: 2 },
      { ruleId: 'dbg-tracerpid', suggestions: 1 },
      { ruleId: 'hook-maps-open', suggestions: 1 },
    ])
  })
})

describe('reviewed confidence', () => {
  it('a rejected item takes its confidence from the matching suggestion', () => {
    const items = reviewedItems([], [{ target: ALL[1].target, category: 'hook', dismissedAt: 'T' }], INDEX, ALL)
    expect(items[0].confidence).toBe(0.5)
    expect(applyReviewedFilter(items, { ...DEFAULT_FILTER, minConfidence: 40 })).toHaveLength(1)
  })
})
