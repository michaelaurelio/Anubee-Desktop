import { describe, it, expect } from 'vitest'
import {
  parseSidecar, serializeSidecar, upsertTag, removeTag, tagsByTarget, orphanedTags,
  addDismissed, isDismissed, openSuggestions, targetLabel, tagErrors, type Tag, type RaspCategory, type Dismissed,
} from '../src/shared/project-store'
import type { Suggestion } from '../src/shared/rasp-heuristics'

const tag = (over: Partial<Tag> = {}): Tag => ({
  target: 'nat:libexample.so!check_su', category: 'root', source: 'manual',
  createdAt: '2026-07-06T00:00:00.000Z', ...over,
})

describe('project-store', () => {
  it('round-trips a sidecar', () => {
    const text = serializeSidecar({ file: 'run.jsonl', ingestedAt: 'T' }, [tag()])
    const { tags, errors } = parseSidecar(text)
    expect(errors).toEqual([])
    expect(tags).toEqual([tag()])
  })

  it('tolerates corrupt input without throwing', () => {
    const { tags, errors } = parseSidecar('{not json')
    expect(tags).toEqual([])
    expect(errors.length).toBeGreaterThan(0)
  })

  it('drops malformed tag entries but keeps valid ones', () => {
    const text = JSON.stringify({
      schemaVersion: 1, run: { file: 'f', ingestedAt: 'T' },
      tags: [tag(), { target: 'x' /* missing category/source/createdAt */ }],
    })
    const { tags, errors } = parseSidecar(text)
    expect(tags).toEqual([tag()])
    expect(errors.length).toBe(1)
  })

  it('upsert replaces the same (target, category)', () => {
    const a = tag({ note: 'first' })
    const b = tag({ note: 'second' })
    expect(upsertTag([a], b)).toEqual([b])
  })

  it('remove drops the matching (target, category) tag', () => {
    const a = tag()
    const b = tag({ category: 'hook' })
    expect(removeTag([a, b], 'nat:libexample.so!check_su', 'root')).toEqual([b])
  })

  it('tagsByTarget returns all tags on a target', () => {
    const a = tag()
    const b = tag({ category: 'hook' })
    const c = tag({ target: 'sys:openat' })
    expect(tagsByTarget([a, b, c], 'nat:libexample.so!check_su')).toEqual([a, b])
  })

  it('orphanedTags selects the tags whose target is in the orphan set', () => {
    const live = tag({ target: 'sys:openat' })
    const gone = tag({ target: 'nat:libexample.so!removed' })
    expect(orphanedTags([live, gone], new Set(['nat:libexample.so!removed']))).toEqual([gone])
    expect(orphanedTags([live, gone], new Set())).toEqual([])
  })

  it('never reports a rasp: target as orphaned, even when absent from the node set', () => {
    const synthetic = tag({ target: 'rasp:unattributed:root' })
    expect(orphanedTags([synthetic], new Set())).toEqual([])
    expect(orphanedTags([synthetic], new Set(['rasp:unattributed:root']))).toEqual([])
  })
})

describe('targetLabel', () => {
  it('renders a synthetic target as prose', () => {
    expect(targetLabel('rasp:unattributed:root')).toBe('unattributed root checks (caller truncated)')
    expect(targetLabel('rasp:unattributed:hook')).toBe('unattributed hook checks (caller truncated)')
  })

  it('leaves a real node id untouched', () => {
    expect(targetLabel('nat:libsentinel.so!check_root')).toBe('nat:libsentinel.so!check_root')
    expect(targetLabel('java:dev.anubee.detector.RootCheck.run')).toBe('java:dev.anubee.detector.RootCheck.run')
  })
})

import { parseSidecar as _parseSidecar, serializeSidecar as _serializeSidecar } from '../src/shared/project-store'
import type { Rule as _Rule } from '../src/shared/rasp-heuristics'

describe('sidecar rules', () => {
  const projRule: _Rule = { id: 'p-1', category: 'custom', confidence: 0.4, rationale: 'proj', enabled: true, source: 'project',
    steps: [{ syscalls: ['openat'], field: 'string_args', op: 'equals', value: '/x' }], correlate: 'symbol+tid', maxGap: 50,
    mode: 'ordered', minOccurrences: 1 }

  it('round-trips rules and enabledOverrides through serialize/parse', () => {
    const text = _serializeSidecar({ file: 'run.jsonl', ingestedAt: 'now' }, [], [projRule], { 'root-paths': false })
    const back = _parseSidecar(text)
    expect(back.rules.map(r => r.id)).toEqual(['p-1'])
    expect(back.rules[0].source).toBe('project')
    expect(back.enabledOverrides).toEqual({ 'root-paths': false })
  })

  it('defaults rules/enabledOverrides to empty when the sidecar predates them', () => {
    const back = _parseSidecar(JSON.stringify({ schemaVersion: 1, run: { file: 'r', ingestedAt: 'x' }, tags: [] }))
    expect(back.rules).toEqual([])
    expect(back.enabledOverrides).toEqual({})
  })

  it('migrates an override on a renamed built-in id to its replacement', () => {
    const back = _parseSidecar(JSON.stringify({
      schemaVersion: 3, run: { file: 'r', ingestedAt: 'x' }, tags: [], enabledOverrides: { 'hook-maps': false },
    }))
    expect(back.enabledOverrides).toEqual({ 'hook-maps-open': false })
  })

  it('drops an override on a deleted built-in id without error', () => {
    const back = _parseSidecar(JSON.stringify({
      schemaVersion: 3, run: { file: 'r', ingestedAt: 'x' }, tags: [],
      enabledOverrides: { 'dbg-status-read': false, 'hook-frida-sock': true },
    }))
    expect(back.enabledOverrides).toEqual({})
  })
})

describe('dismissed suggestions', () => {
  it('addDismissed is idempotent and isDismissed matches (target, category)', async () => {
    const { addDismissed, isDismissed } = await import('@shared/project-store')
    let d = addDismissed([], 'nat:libsentinel.so!chk', 'root')
    d = addDismissed(d, 'nat:libsentinel.so!chk', 'root') // dup
    expect(d).toHaveLength(1)
    expect(isDismissed(d, 'nat:libsentinel.so!chk', 'root')).toBe(true)
    expect(isDismissed(d, 'nat:libsentinel.so!chk', 'debugger')).toBe(false)
  })
  it('serialize -> parse round-trips the dismissed list', async () => {
    const { serializeSidecar, parseSidecar } = await import('@shared/project-store')
    const text = serializeSidecar({ file: 'r.jsonl', ingestedAt: 'now' }, [], [], {}, [{ target: 'nat:x', category: 'hook' }])
    const back = parseSidecar(text)
    expect(back.dismissed).toEqual([{ target: 'nat:x', category: 'hook' }])
  })
  it('round-trips dismissedAt through the sidecar', async () => {
    const { serializeSidecar, parseSidecar, addDismissed } = await import('@shared/project-store')
    const d = addDismissed([], 'nat:x', 'hook', '2026-12-02T10:00:00.000Z')
    expect(d).toEqual([{ target: 'nat:x', category: 'hook', dismissedAt: '2026-12-02T10:00:00.000Z' }])
    const back = parseSidecar(serializeSidecar({ file: 'r.jsonl', ingestedAt: 'now' }, [], [], {}, d))
    expect(back.dismissed).toEqual(d)
  })
  it('loads an older dismissal without a date', async () => {
    const { normalizeDismissed } = await import('@shared/project-store')
    const out = normalizeDismissed([{ target: 'nat:x', category: 'hook' }])
    expect(out).toEqual([{ target: 'nat:x', category: 'hook' }])
    expect(out[0]).not.toHaveProperty('dismissedAt')
  })
  it('drops a non-string dismissedAt but keeps the entry', async () => {
    const { normalizeDismissed } = await import('@shared/project-store')
    expect(normalizeDismissed([{ target: 'nat:x', category: 'hook', dismissedAt: 12 }]))
      .toEqual([{ target: 'nat:x', category: 'hook' }])
  })
  it('drops a malformed, oversized or future dismissedAt but keeps the entry', async () => {
    const { normalizeDismissed } = await import('@shared/project-store')
    for (const dismissedAt of ['yesterday', '2026-13-45T00:00:00Z', 'x'.repeat(1000), `2026-12-02T10:00:00.000Z${' '.repeat(40)}`, '9999-01-01T00:00:00.000Z']) {
      expect(normalizeDismissed([{ target: 'nat:x', category: 'hook', dismissedAt }]), dismissedAt.slice(0, 30))
        .toEqual([{ target: 'nat:x', category: 'hook' }])
    }
    expect(normalizeDismissed([{ target: 'nat:x', category: 'hook', dismissedAt: '2026-12-02T10:00:00+07:00' }])[0].dismissedAt)
      .toBe('2026-12-02T10:00:00+07:00')
  })
  it('removeDismissed removes only that pair', async () => {
    const { removeDismissed } = await import('@shared/project-store')
    const list = [
      { target: 'nat:x', category: 'hook' as const }, { target: 'nat:x', category: 'root' as const },
      { target: 'nat:y', category: 'hook' as const },
    ]
    expect(removeDismissed(list, 'nat:x', 'hook')).toEqual(list.slice(1))
  })
})

describe('sidecar schemaVersion', () => {
  it('reads a v1 sidecar and writes v3', () => {
    const v1 = JSON.stringify({
      schemaVersion: 1, run: { file: 'r.jsonl', ingestedAt: 'now' }, tags: [], rules: [], enabledOverrides: {},
    })
    expect(parseSidecar(v1).errors).toEqual([])
    const out = JSON.parse(serializeSidecar({ file: 'r.jsonl', ingestedAt: 'now' }, []))
    expect(out.schemaVersion).toBe(3)
  })
})

describe('tag identity includes category', () => {
  const t = (category: RaspCategory): Tag =>
    ({ target: 'nat:libsentinel.so!chk', category, source: 'manual', createdAt: 'now' })

  it('upsert keeps two categories on one target', () => {
    const tags = upsertTag(upsertTag([], t('root')), t('hook'))
    expect(tags).toHaveLength(2)
  })
  it('still replaces the same category on the same target', () => {
    const tags = upsertTag(upsertTag([], t('root')), { ...t('root'), note: 'second' })
    expect(tags).toHaveLength(1)
    expect(tags[0].note).toBe('second')
  })
  it('removeTag(tags, target, category) removes only that category', () => {
    const tags = removeTag(upsertTag(upsertTag([], t('root')), t('hook')), 'nat:libsentinel.so!chk', 'root')
    expect(tags.map(x => x.category)).toEqual(['hook'])
  })
})

describe('legacy offsets', () => {
  const T = 'nat:libsentinel.so!chk'
  const legacy = (tags: unknown[], dismissed: unknown[] = []) =>
    JSON.stringify({ schemaVersion: 3, run: { file: 'r', ingestedAt: 'i' }, tags, dismissed })
  const row = (o: Record<string, unknown>) => ({ target: T, category: 'hook', source: 'heuristic', createdAt: 'c', ...o })

  it('drops offset without reporting an error', () => {
    const { tags, errors } = parseSidecar(legacy([row({ offset: '[unmapped]' })]))
    expect(errors).toEqual([])
    expect(tags).toEqual([{ target: T, category: 'hook', source: 'heuristic', createdAt: 'c' }])
  })
  it('prefers the tag that had no offset', () => {
    const { tags } = parseSidecar(legacy([row({ offset: '0x10', note: 'a' }), row({ note: 'whole' })]))
    expect(tags).toHaveLength(1)
    expect(tags[0].note).toBe('whole')
  })
  it('keeps the first when every duplicate had an offset', () => {
    const { tags } = parseSidecar(legacy([row({ offset: '0x10', note: 'a' }), row({ offset: '0x20', note: 'b' })]))
    expect(tags.map(t => t.note)).toEqual(['a'])
  })
  it('keeps first-appearance order', () => {
    const { tags } = parseSidecar(legacy([row({ category: 'root' }), row({ offset: '0x1' }), row({ category: 'debugger' }), row({})]))
    expect(tags.map(t => t.category)).toEqual(['root', 'hook', 'debugger'])
  })
  it('drops call-site dismissals and keeps row-level ones', () => {
    const { dismissed } = parseSidecar(legacy([], [
      { target: T, category: 'hook', offset: '0x10' }, { target: T, category: 'root' }, { target: T, category: 'root' }]))
    expect(dismissed).toEqual([{ target: T, category: 'root' }])
  })
  it('serialize strips offset and dedupes', () => {
    const out = JSON.parse(serializeSidecar({ file: 'r', ingestedAt: 'i' },
      [row({ offset: '0x10' }), row({})] as Tag[], [], {}, [{ target: T, category: 'hook', offset: '0x1' } as Dismissed]))
    expect(out.tags).toEqual([{ target: T, category: 'hook', source: 'heuristic', createdAt: 'c' }])
    expect(out.dismissed).toEqual([])
  })
  it('tagErrors names each malformed entry by index', () => {
    expect(tagErrors([row({}), { target: 'x' }, row({ category: 'root' }), 'junk'])).toEqual([
      'tag[1] is malformed', 'tag[3] is malformed',
    ])
    expect(tagErrors([row({})])).toEqual([])
  })
  it('isDismissed matches only its own (target, category)', () => {
    const d = addDismissed([], 'n', 'hook')
    expect(isDismissed(d, 'n', 'hook')).toBe(true)
    expect(isDismissed(d, 'n', 'root')).toBe(false)
  })
})

describe('openSuggestions', () => {
  const sugg = (over: Partial<Suggestion> = {}): Suggestion => ({
    target: 'nat:libsentinel.so!chk', category: 'hook', confidence: 0.9,
    rationale: 'maps scan', occurrences: 3, ...over,
  })
  const tag = (over: Partial<Tag> = {}): Tag => ({
    target: 'nat:libsentinel.so!chk', category: 'hook', source: 'heuristic',
    createdAt: '2026-07-06T00:00:00.000Z', ...over,
  })

  it('a tag on (target, category) removes the row', () => {
    expect(openSuggestions([sugg()], [tag({ category: 'hook' })], [])).toEqual([])
  })

  it('a tag in another category keeps the row', () => {
    expect(openSuggestions([sugg()], [tag({ category: 'root' })], [])).toHaveLength(1)
  })

  it('a dismissal on (target, category) removes the row', () => {
    expect(openSuggestions([sugg()], [], [{ target: sugg().target, category: 'hook' }])).toEqual([])
  })

  it('an untouched row is returned unchanged', () => {
    expect(openSuggestions([sugg()], [], [])).toEqual([sugg()])
  })
})

describe('suggestionToTag', () => {
  it('mints a heuristic tag carrying confidence and rationale', async () => {
    const { suggestionToTag } = await import('@shared/project-store')
    const s = { target: 'sys:ptrace', category: 'debugger' as const, confidence: 0.9,
      rationale: 'TRACEME', occurrences: 3 }
    expect(suggestionToTag(s, 'T')).toEqual({
      target: 'sys:ptrace', category: 'debugger', source: 'heuristic',
      confidence: 0.9, rationale: 'TRACEME', createdAt: 'T',
    })
  })
})
