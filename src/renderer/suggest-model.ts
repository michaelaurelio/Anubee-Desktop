// Pure models behind the Suggestions view: which suggestions are still open,
// what has been reviewed, and the Filter & sort popup's state. No DOM here.
import { openSuggestions, targetLabel, type Tag, type Dismissed, type RaspCategory } from '@shared/project-store'
import type { Suggestion } from '@shared/rasp-heuristics'
import type { MatchIndexEntry, RuleCount } from '@shared/suggest-evidence'

export type ReviewState = 'confirmed' | 'rejected'

// An open suggestion with its rule breakdown. `order` is its index in
// suggest()'s result, which is first-seen-in-run order.
export interface OpenItem { s: Suggestion; rules: RuleCount[]; tids: number[]; order: number }

export interface ReviewedItem {
  target: string
  category: RaspCategory
  state: ReviewState
  at?: string            // tag createdAt / dismissal dismissedAt (ISO)
  confidence?: number
  occurrences: number    // under the current rules; 0 when no longer matched
  rules: RuleCount[]
  tids: number[]
  matched: boolean       // the pair still has matches under the current rules
  note?: string
}

export interface SuggestFilter {
  categories: RaspCategory[] | null  // null = all
  rules: string[] | null             // null = all; else keep items with any selected rule
  minConfidence: number              // percent, 0-100
  sort: 'default' | 'confidence' | 'occurrences' | 'target'
  dir: 'asc' | 'desc'                // 'desc' on 'default' = the natural order
  states: ReviewState[] | null       // Reviewed tab only; null = both
}

export const DEFAULT_FILTER: SuggestFilter = Object.freeze({
  categories: null, rules: null, minConfidence: 0, sort: 'default', dir: 'desc', states: null,
}) as SuggestFilter

const pairKey = (target: string, category: string): string => `${target}\u0000${category}`

function indexByPair(index: MatchIndexEntry[]): Map<string, MatchIndexEntry> {
  return new Map(index.map(e => [pairKey(e.target, e.category), e]))
}

export function openItems(all: Suggestion[], index: MatchIndexEntry[], tags: Tag[], dismissed: Dismissed[]): OpenItem[] {
  const byPair = indexByPair(index)
  const order = new Map(all.map((s, i) => [s, i]))
  return openSuggestions(all, tags, dismissed).map(s => {
    const e = byPair.get(pairKey(s.target, s.category))
    return { s, rules: e?.rules ?? [], tids: e?.tids ?? [], order: order.get(s)! }
  })
}

// Newest first; entries with no date (dismissals written before dismissedAt
// existed) go last, keeping their relative order.
function byNewest<T extends { at?: string }>(a: T, b: T): number {
  if (a.at === undefined || b.at === undefined) return a.at === undefined ? (b.at === undefined ? 0 : 1) : -1
  return a.at < b.at ? 1 : a.at > b.at ? -1 : 0
}

// Confirmed (heuristic-sourced tags) and rejected (dismissals) suggestions.
// Manual tags were never suggestions, so they are not listed. A dismissal
// stores no confidence, so a rejected item takes it from the suggestion it
// still matches (`all`, the run's suggest() result), else has none.
export function reviewedItems(tags: Tag[], dismissed: Dismissed[], index: MatchIndexEntry[], all: Suggestion[] = []): ReviewedItem[] {
  const byPair = indexByPair(index)
  const confOf = new Map(all.map(s => [pairKey(s.target, s.category), s.confidence]))
  const evidence = (target: string, category: RaspCategory): Pick<ReviewedItem, 'occurrences' | 'rules' | 'tids' | 'matched'> => {
    const e = byPair.get(pairKey(target, category))
    return {
      occurrences: e ? e.rules.reduce((n, r) => n + r.occurrences, 0) : 0,
      rules: e?.rules ?? [], tids: e?.tids ?? [], matched: e !== undefined,
    }
  }
  const out: ReviewedItem[] = []
  for (const t of tags) {
    if (t.source !== 'heuristic') continue
    const item: ReviewedItem = { target: t.target, category: t.category, state: 'confirmed', at: t.createdAt, ...evidence(t.target, t.category) }
    if (t.confidence !== undefined) item.confidence = t.confidence
    if (t.note !== undefined) item.note = t.note
    out.push(item)
  }
  for (const d of dismissed) {
    const item: ReviewedItem = { target: d.target, category: d.category, state: 'rejected', ...evidence(d.target, d.category) }
    if (d.dismissedAt !== undefined) item.at = d.dismissedAt
    const conf = confOf.get(pairKey(d.target, d.category))
    if (conf !== undefined) item.confidence = conf
    out.push(item)
  }
  return out.sort(byNewest)
}

export function isDefaultFilter(f: SuggestFilter): boolean {
  return f.categories === null && f.rules === null && f.minConfidence === DEFAULT_FILTER.minConfidence &&
    f.sort === DEFAULT_FILTER.sort && f.dir === DEFAULT_FILTER.dir && f.states === null
}

interface Filterable { category: RaspCategory; confidence?: number; rules: RuleCount[] }

function keep(x: Filterable, f: SuggestFilter): boolean {
  if (f.categories !== null && !f.categories.includes(x.category)) return false
  if (f.rules !== null && !x.rules.some(r => f.rules!.includes(r.ruleId))) return false
  if (f.minConfidence > 0 && Math.round((x.confidence ?? 0) * 100) < f.minConfidence) return false
  return true
}

// Sort with the direction applied; ties keep the natural (input) order.
function sorted<T>(items: T[], f: SuggestFilter, key: (x: T) => number | string): T[] {
  const sign = f.dir === 'desc' ? -1 : 1
  return items
    .map((x, i) => ({ x, i }))
    .sort((a, b) => {
      const ka = key(a.x), kb = key(b.x)
      const c = ka < kb ? -1 : ka > kb ? 1 : 0
      return c !== 0 ? c * sign : a.i - b.i
    })
    .map(e => e.x)
}

export function applyOpenFilter(items: OpenItem[], f: SuggestFilter): OpenItem[] {
  const kept = items.filter(i => keep({ category: i.s.category, confidence: i.s.confidence, rules: i.rules }, f))
  switch (f.sort) {
    case 'default': {
      const natural = [...kept].sort((a, b) => a.order - b.order)
      return f.dir === 'desc' ? natural : natural.reverse()
    }
    case 'confidence': return sorted(kept, f, i => i.s.confidence)
    case 'occurrences': return sorted(kept, f, i => i.s.occurrences)
    case 'target': return sorted(kept, f, i => targetLabel(i.s.target).toLowerCase())
  }
}

export function applyReviewedFilter(items: ReviewedItem[], f: SuggestFilter): ReviewedItem[] {
  const kept = items.filter(i => keep(i, f) && (f.states === null || f.states.includes(i.state)))
  switch (f.sort) {
    case 'default': {
      const natural = [...kept].sort(byNewest)
      return f.dir === 'desc' ? natural : natural.reverse()
    }
    case 'confidence': return sorted(kept, f, i => i.confidence ?? 0)
    case 'occurrences': return sorted(kept, f, i => i.occurrences)
    case 'target': return sorted(kept, f, i => targetLabel(i.target).toLowerCase())
  }
}

// Rules that fired on this run, with how many suggestion rows each produced:
// the Filter & sort popup's rule list. Most productive first, then by id.
export function firedRules(index: MatchIndexEntry[]): { ruleId: string; suggestions: number }[] {
  const n = new Map<string, number>()
  for (const e of index) for (const r of e.rules) n.set(r.ruleId, (n.get(r.ruleId) ?? 0) + 1)
  return [...n.entries()]
    .map(([ruleId, suggestions]) => ({ ruleId, suggestions }))
    .sort((a, b) => b.suggestions - a.suggestions || a.ruleId.localeCompare(b.ruleId))
}
