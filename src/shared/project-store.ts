// The tag sidecar model. Pure and fs-free: main reads/writes the file, this
// module only parses, validates, serialises, and edits the in-memory tag list.
// A tag's identity is (target, category) - the graph node id and the RASP
// behaviour it implements. Node/edge id grammar comes from graph-shape.

import { coerceRules, coerceOverrides, type Rule, type Suggestion } from './rasp-heuristics'

export type RaspCategory = 'root' | 'debugger' | 'emulator' | 'integrity' | 'hook' | 'custom'

export interface Tag {
  target: string // "nat:<mod>!<sym>" | "java:<method>" | "sys:<name>" | "edge:<src>=><target>"
  category: RaspCategory
  note?: string
  source: 'manual' | 'heuristic'
  confidence?: number // heuristic-sourced only
  rationale?: string // heuristic-sourced only
  createdAt: string // ISO
}

// A rejected heuristic suggestion. Identity is (target, category).
export interface Dismissed {
  target: string
  category: RaspCategory
  dismissedAt?: string // ISO; absent on dismissals written before it existed
}

export interface Sidecar {
  schemaVersion: 1 | 2 | 3
  run: { file: string; ingestedAt: string }
  tags: Tag[]
  rules?: Rule[]
  enabledOverrides?: Record<string, boolean>
  dismissed?: Dismissed[]
}

export const CATEGORIES: RaspCategory[] = ['root', 'debugger', 'emulator', 'integrity', 'hook', 'custom']

// A rasp:unattributed:<category> target is a real, taggable finding with no graph
// node - it exists because Anubee truncates java_stack, so the app's own caller is
// not recoverable. Print it as prose; the raw id means nothing to an analyst.
const UNATTRIBUTED = /^rasp:unattributed:(.+)$/

export function targetLabel(target: string): string {
  const m = UNATTRIBUTED.exec(target)
  return m ? `unattributed ${m[1]} checks (caller truncated)` : target
}

// Validate one entry into a Tag, or return null (caller records the error).
function coerceTag(v: unknown): Tag | null {
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  if (typeof o.target !== 'string') return null
  if (typeof o.category !== 'string' || !CATEGORIES.includes(o.category as RaspCategory)) return null
  if (o.source !== 'manual' && o.source !== 'heuristic') return null
  if (typeof o.createdAt !== 'string') return null
  const t: Tag = {
    target: o.target, category: o.category as RaspCategory, source: o.source, createdAt: o.createdAt,
  }
  if (typeof o.note === 'string') t.note = o.note
  if (typeof o.confidence === 'number') t.confidence = o.confidence
  if (typeof o.rationale === 'string') t.rationale = o.rationale
  return t
}

const identity = (t: { target: string; category: string }): string => `${t.target}\u0000${t.category}`
const hasOffset = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && typeof (v as { offset?: unknown }).offset === 'string'

// Coerce raw tag entries and collapse them to one tag per (target, category).
// Sidecars written before tags lost their call-site offset can hold several
// tags for one identity; the winner is the first entry that never had an
// offset (the whole-node tag), else the first entry, and it keeps the position
// of its identity's first appearance. `malformed` lists the indexes dropped.
export function normalizeTags(raw: unknown[]): { tags: Tag[]; malformed: number[] } {
  const malformed: number[] = []
  const order: string[] = []
  const won = new Map<string, { tag: Tag; whole: boolean }>()
  raw.forEach((entry, i) => {
    const t = coerceTag(entry)
    if (!t) { malformed.push(i); return }
    const k = identity(t)
    const whole = !hasOffset(entry)
    const prev = won.get(k)
    if (!prev) { order.push(k); won.set(k, { tag: t, whole }) }
    else if (!prev.whole && whole) won.set(k, { tag: t, whole })
  })
  return { tags: order.map(k => won.get(k)!.tag), malformed }
}

const malformedErrors = (idx: number[]): string[] => idx.map(i => `tag[${i}] is malformed`)

// The load errors for a raw tag list (e.g. a project bundle's), in the same
// words parseSidecar reports them.
export function tagErrors(raw: unknown[]): string[] {
  return malformedErrors(normalizeTags(raw).malformed)
}

// A dismissal time worth keeping: a bounded ISO 8601 date-time that parses and
// is not in the future (a day of clock skew allowed). Anything else (free text,
// a huge string, a far-future date that would pin the item to the top of the
// newest-first Reviewed list) is dropped, the dismissal itself kept.
const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/
const DAY_MS = 86_400_000
function validStamp(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 40 || !ISO_STAMP.test(v)) return false
  const t = Date.parse(v)
  return Number.isFinite(t) && t <= Date.now() + DAY_MS
}

// Coerce raw dismissals, one per (target, category). An entry carrying an
// offset only ever hid one call-site child row, so it is dropped.
export function normalizeDismissed(v: unknown): Dismissed[] {
  if (!Array.isArray(v)) return []
  const out: Dismissed[] = []
  const seen = new Set<string>()
  for (const e of v) {
    if (typeof e !== 'object' || e === null || hasOffset(e)) continue
    const o = e as Record<string, unknown>
    if (typeof o.target !== 'string' || typeof o.category !== 'string' || !CATEGORIES.includes(o.category as RaspCategory)) continue
    const d: Dismissed = { target: o.target, category: o.category as RaspCategory }
    if (validStamp(o.dismissedAt)) d.dismissedAt = o.dismissedAt
    if (seen.has(identity(d))) continue
    seen.add(identity(d))
    out.push(d)
  }
  return out
}

export function parseSidecar(text: string): { tags: Tag[]; rules: Rule[]; enabledOverrides: Record<string, boolean>; dismissed: Dismissed[]; errors: string[] } {
  let root: unknown
  try {
    root = JSON.parse(text)
  } catch (e) {
    return { tags: [], rules: [], enabledOverrides: {}, dismissed: [], errors: [`invalid JSON: ${(e as Error).message}`] }
  }
  const obj = root as { tags?: unknown; rules?: unknown; enabledOverrides?: unknown; dismissed?: unknown }
  const errors: string[] = []
  const tags: Tag[] = []
  if (!Array.isArray(obj.tags)) {
    errors.push('sidecar has no tags array')
  } else {
    const n = normalizeTags(obj.tags)
    tags.push(...n.tags)
    errors.push(...malformedErrors(n.malformed))
  }
  const ruleArr = Array.isArray(obj.rules) ? obj.rules : []
  const { rules, errors: ruleErrors } = coerceRules(ruleArr, 'project')
  errors.push(...ruleErrors)
  return { tags, rules, enabledOverrides: coerceOverrides(obj.enabledOverrides), dismissed: normalizeDismissed(obj.dismissed), errors }
}

export function serializeSidecar(
  run: { file: string; ingestedAt: string },
  tags: Tag[],
  rules: Rule[] = [],
  enabledOverrides: Record<string, boolean> = {},
  dismissed: Dismissed[] = [],
): string {
  const sidecar: Sidecar = {
    schemaVersion: 3, run, tags: normalizeTags(tags).tags, rules, enabledOverrides,
    dismissed: normalizeDismissed(dismissed),
  }
  return JSON.stringify(sidecar, null, 2)
}

// A confirmed suggestion becomes a heuristic-sourced tag (keeps its confidence
// + rationale so the export can cite why it was flagged). Shared by the renderer
// Confirm button and the suggest.confirm command.
export function suggestionToTag(s: Suggestion, now: string): Tag {
  return {
    target: s.target, category: s.category, source: 'heuristic',
    confidence: s.confidence, rationale: s.rationale, createdAt: now,
  }
}

export function isDismissed(list: Dismissed[], target: string, category: RaspCategory): boolean {
  return list.some(d => d.target === target && d.category === category)
}

export function addDismissed(list: Dismissed[], target: string, category: RaspCategory, now?: string): Dismissed[] {
  if (isDismissed(list, target, category)) return list
  return [...list, now === undefined ? { target, category } : { target, category, dismissedAt: now }]
}

// Undo of a rejection: drop exactly that (target, category) pair.
export function removeDismissed(list: Dismissed[], target: string, category: RaspCategory): Dismissed[] {
  return list.filter(d => !(d.target === target && d.category === category))
}

// One node can implement several RASP behaviours, so identity is the pair.
function sameIdentity(a: Tag, target: string, category: RaspCategory): boolean {
  return a.target === target && a.category === category
}

export function upsertTag(tags: Tag[], tag: Tag): Tag[] {
  const rest = tags.filter(t => !sameIdentity(t, tag.target, tag.category))
  return [...rest, tag]
}

export function removeTag(tags: Tag[], target: string, category: RaspCategory): Tag[] {
  return tags.filter(t => !sameIdentity(t, target, category))
}

export function tagsByTarget(tags: Tag[], target: string): Tag[] {
  return tags.filter(t => t.target === target)
}

// Tags whose target no longer matches any node/edge in the active run - the
// caller supplies the orphaned-target set (computed against the live run).
// A rasp: target (e.g. rasp:unattributed:root) is excluded even if it is in
// that set: it is a synthetic finding target that by design never has a graph
// node, so it is orphaned-by-construction and must never surface as if a
// re-ingest broke it.
export function orphanedTags(tags: Tag[], orphanTargets: Set<string>): Tag[] {
  return tags.filter(t => !t.target.startsWith('rasp:') && orphanTargets.has(t.target))
}

// The Suggestions popup's read-path filter: a row drops once its
// (target, category) is tagged or dismissed.
export function openSuggestions(all: Suggestion[], tags: Tag[], dismissed: Dismissed[]): Suggestion[] {
  return all.filter(s =>
    !isDismissed(dismissed, s.target, s.category) &&
    !tags.some(t => sameIdentity(t, s.target, s.category)))
}
