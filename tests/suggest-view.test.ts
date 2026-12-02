// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSuggestView, type SuggestViewDeps } from '../src/renderer/suggest-view'
import type { Rule, Suggestion } from '../src/shared/rasp-heuristics'
import type { SyscallEvent } from '../src/shared/events'
import { suggestionToTag, addDismissed, type Tag, type Dismissed } from '../src/shared/project-store'
import type { EvidenceOccurrence, MatchIndexEntry, OccurrencePage } from '../src/shared/suggest-evidence'

const ALL: Suggestion[] = [
  { target: 'nat:libexample.so!check_env', category: 'root', confidence: 0.9, rationale: 'r', occurrences: 4 },
  { target: 'nat:libexample.so!scan_maps', category: 'hook', confidence: 0.55, rationale: 'r', occurrences: 12 },
  { target: 'rasp:unattributed:debugger', category: 'debugger', confidence: 0.6, rationale: 'r', occurrences: 2 },
]
const INDEX: MatchIndexEntry[] = [
  { target: ALL[0].target, category: 'root', rules: [{ ruleId: 'root-paths', occurrences: 3 }, { ruleId: 'root-found', occurrences: 1 }], tids: [101] },
  { target: ALL[1].target, category: 'hook', rules: [{ ruleId: 'hook-maps-open', occurrences: 12 }], tids: [101, 102] },
  { target: ALL[2].target, category: 'debugger', rules: [{ ruleId: 'dbg-tracerpid', occurrences: 2 }], tids: [103] },
]

export interface Harness { host: HTMLElement; deps: SuggestViewDeps; tags: Tag[]; dismissed: Dismissed[] }

export function harness(over: Partial<SuggestViewDeps> = {}, state: { tags?: Tag[]; dismissed?: Dismissed[] } = {}): Harness {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const h: Harness = { host, tags: state.tags ?? [], dismissed: state.dismissed ?? [], deps: undefined as unknown as SuggestViewDeps }
  h.deps = {
    runId: () => 1,
    suggest: vi.fn(async () => ALL),
    index: vi.fn(async () => INDEX),
    occurrences: vi.fn(async () => ({ total: 0, items: [] })),
    positions: vi.fn(async () => ({ min: 0, max: 0, points: [] })),
    eventsByIds: vi.fn(async () => []),
    rules: vi.fn(async () => []),
    tags: () => h.tags,
    dismissed: () => h.dismissed,
    confirm: vi.fn(async () => {}),
    reject: vi.fn(async () => {}),
    undo: vi.fn(async () => {}),
    openInGraph: vi.fn(async () => 'opened' as const),
    clearFilterAndOpen: vi.fn(async () => {}),
    ...over,
  }
  return h
}

async function shown(h: Harness) {
  const view = createSuggestView(h.host, h.deps)
  view.setActive(true)
  await view.refresh()
  return view
}

afterEach(() => { document.body.innerHTML = '' })

describe('Suggestions view shell', () => {
  it('asks for a run when none is loaded', async () => {
    const h = harness({ runId: () => undefined })
    await shown(h)
    expect(h.host.textContent).toContain('Please load a run first.')
    expect(h.host.querySelectorAll('.sx-row')).toHaveLength(0)
    expect(h.deps.suggest).not.toHaveBeenCalled()
  })

  it('renders one row per open suggestion with chip, label and counts', async () => {
    const h = harness()
    await shown(h)
    const rows = [...h.host.querySelectorAll('.sx-row')]
    expect(rows).toHaveLength(3)
    expect(rows[0].querySelector('.cat-chip')?.textContent).toBe('ROOT')
    expect(rows[0].querySelector('.sx-target')?.textContent).toBe('nat:libexample.so!check_env')
    expect(rows[0].querySelector('.sx-meta')?.textContent).toBe('90% · 4x · 2 rules')
    expect(rows[1].querySelector('.sx-meta')?.textContent).toBe('55% · 12x · 1 rule')
    expect(rows[2].querySelector('.sx-target')?.textContent).toBe('unattributed debugger checks (caller truncated)')
    expect(h.host.querySelector('.sx-list-head .sx-count')?.textContent).toBe('3')
  })

  it('renders the empty state when suggest returns nothing', async () => {
    const h = harness({ suggest: vi.fn(async () => []), index: vi.fn(async () => []) })
    await shown(h)
    expect(h.host.querySelectorAll('.sx-row')).toHaveLength(0)
    expect(h.host.querySelector('.sx-empty')?.textContent).toContain('No open suggestions')
  })

  it('selects the first row by default', async () => {
    const h = harness()
    await shown(h)
    const sel = h.host.querySelectorAll('.sx-row.sel')
    expect(sel).toHaveLength(1)
    expect(sel[0]).toBe(h.host.querySelector('.sx-row'))
  })

  it('shows reviewed progress as N / M', async () => {
    const h = harness({}, {
      tags: [{ target: 'nat:libexample.so!old', category: 'root', source: 'heuristic', createdAt: '2026-12-01T00:00:00.000Z' }],
      dismissed: [{ target: ALL[1].target, category: 'hook' }],
    })
    await shown(h)
    // 2 open + 2 reviewed (one heuristic tag, one dismissal)
    expect(h.host.querySelector('.sx-progress')?.textContent).toBe('2 / 4 reviewed')
    expect(h.host.querySelector('.sx-tab[data-tab="open"] .sx-n')?.textContent).toBe('2')
    expect(h.host.querySelector('.sx-tab[data-tab="reviewed"] .sx-n')?.textContent).toBe('2')
  })

  it('switches to the Reviewed tab and lists reviewed items', async () => {
    const h = harness({}, {
      dismissed: [{ target: ALL[1].target, category: 'hook', dismissedAt: '2026-12-02T09:00:00.000Z' }],
    })
    await shown(h)
    ;(h.host.querySelector('.sx-tab[data-tab="reviewed"]') as HTMLElement).click()
    const rows = [...h.host.querySelectorAll('.sx-row')]
    expect(rows).toHaveLength(1)
    expect(rows[0].querySelector('.sx-state')?.textContent).toBe('rejected')
    expect(rows[0].classList.contains('rejected')).toBe(true)
    expect(h.host.querySelector('.sx-list-head .sx-title')?.textContent).toBe('Reviewed')
  })
})

describe('Filter & sort popup', () => {
  const funnel = (h: Harness) => h.host.querySelector('.sx-funnel') as HTMLButtonElement
  const openPop = (h: Harness) => { funnel(h).click(); return h.host.querySelector('.sx-pop') as HTMLElement }

  it('funnel is plain by default and outlined after a category toggle', async () => {
    const h = harness()
    await shown(h)
    expect(funnel(h).classList.contains('active')).toBe(false)
    const pop = openPop(h)
    ;(pop.querySelector('.sx-tog[data-cat="hook"]') as HTMLElement).click()
    expect(funnel(h).classList.contains('active')).toBe(true)
    expect(h.host.querySelectorAll('.sx-row')).toHaveLength(2)
  })

  it('funnel returns to plain after Reset', async () => {
    const h = harness()
    await shown(h)
    const pop = openPop(h)
    ;(pop.querySelector('.sx-tog[data-cat="hook"]') as HTMLElement).click()
    ;(pop.querySelector('.sx-reset') as HTMLElement).click()
    expect(funnel(h).classList.contains('active')).toBe(false)
    expect(h.host.querySelectorAll('.sx-row')).toHaveLength(3)
  })

  it('a sort change alone outlines the funnel', async () => {
    const h = harness()
    await shown(h)
    const pop = openPop(h)
    const radio = pop.querySelector('input[name="sx-sort"][value="occurrences"]') as HTMLInputElement
    radio.checked = true
    radio.dispatchEvent(new Event('change', { bubbles: true }))
    expect(funnel(h).classList.contains('active')).toBe(true)
    expect(h.host.querySelector('.sx-row .sx-target')?.textContent).toBe('nat:libexample.so!scan_maps')
    expect(h.host.querySelector('.sx-list-head .sx-count')?.textContent).toBe('3')
  })

  it('rule search narrows the rule list', async () => {
    const h = harness()
    await shown(h)
    const pop = openPop(h)
    expect(pop.querySelectorAll('.sx-rule-opt')).toHaveLength(4)
    const search = pop.querySelector('.sx-rule-search') as HTMLInputElement
    search.value = 'root'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    const ids = [...pop.querySelectorAll<HTMLElement>('.sx-rule-opt')].map(o => o.dataset.rule)
    expect(ids).toEqual(['root-found', 'root-paths'])
  })

  it('list head shows "N of M" when filtered', async () => {
    const h = harness()
    await shown(h)
    const pop = openPop(h)
    const opt = pop.querySelector('.sx-rule-opt[data-rule="hook-maps-open"] input') as HTMLInputElement
    opt.click()
    expect(h.host.querySelector('.sx-list-head .sx-count')?.textContent).toBe('2 of 3')
    expect(pop.querySelector('.sx-pop-count')?.textContent).toBe('2 of 3 shown')
  })

  it('State section appears only on Reviewed', async () => {
    const h = harness()
    await shown(h)
    expect(openPop(h).querySelector('.sx-tog[data-state]')).toBeNull()
    ;(h.host.querySelector('.sx-tab[data-tab="reviewed"]') as HTMLElement).click()
    expect(openPop(h).querySelectorAll('.sx-tog[data-state]')).toHaveLength(2)
  })

  it('tabs keep separate filters', async () => {
    const h = harness()
    await shown(h)
    ;(openPop(h).querySelector('.sx-tog[data-cat="hook"]') as HTMLElement).click()
    ;(h.host.querySelector('.sx-tab[data-tab="reviewed"]') as HTMLElement).click()
    expect(funnel(h).classList.contains('active')).toBe(false)
    ;(h.host.querySelector('.sx-tab[data-tab="open"]') as HTMLElement).click()
    expect(funnel(h).classList.contains('active')).toBe(true)
  })
})

// ---- evidence fixtures ------------------------------------------------------
const rule = (id: string, confidence: number, steps: Rule['steps']): Rule => ({
  id, category: 'root', confidence, rationale: id, enabled: true, source: 'builtin',
  correlate: 'module+tid', maxGap: 5, mode: 'ordered', minOccurrences: 1, steps,
})
const RULES: Rule[] = [
  rule('root-paths', 0.85, [{ syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: '/su$' }]),
  rule('root-found', 0.95, [
    { syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: 'maps$' },
    { syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: '/su$' },
  ]),
]

function evt(id: number, path: string, over: Partial<SyscallEvent> = {}): SyscallEvent {
  return {
    type: 'syscall', id, pid: 100, tid: 101, syscall_nr: 56, syscall: 'openat', args: ['0x0'], retval: id % 2 ? 3 : -2,
    string_args: { '1': path }, fd_args: {}, decoded_args: {},
    backtrace: [{ frame: 0, addr: '0x1', symbol: 'libc.so!openat+0x8' }, { frame: 1, addr: '0x2', symbol: 'libexample.so!check_env+0x10' }],
    ...over,
  } as SyscallEvent
}

// Occurrence 0 is the two-step root-found sequence, the rest single root-paths hits.
function occurrencesOf(total: number) {
  const all: EvidenceOccurrence[] = Array.from({ length: total }, (_, i) => i === 0
    ? { occ: 0, ruleId: 'root-found', steps: [{ step: 0, eventId: 10, tid: 101, gap: null }, { step: 1, eventId: 14, tid: 101, gap: 1 }] }
    : { occ: i, ruleId: 'root-paths', steps: [{ step: 0, eventId: 10 + i * 10, tid: 101, gap: null }] })
  return vi.fn(async (_r: number, _t: string, _c: string, offset: number, limit: number): Promise<OccurrencePage> =>
    ({ total, items: all.slice(offset, offset + limit) }))
}
function positionsOf(total: number) {
  return vi.fn(async () => ({
    min: 1, max: 1 + total * 10,
    points: Array.from({ length: total }, (_, i) => ({ occ: i, eventId: i === 0 ? 10 : 10 + i * 10, tid: 101 })),
  }))
}
const eventsFor = vi.fn(async (ids: number[]) => ids.map(id => evt(id, id === 10 ? '/proc/self/maps' : '/system/xbin/su')))

function evidenceHarness(total = 4, over: Partial<SuggestViewDeps> = {}, state: { tags?: Tag[]; dismissed?: Dismissed[] } = {}): Harness {
  return harness({ rules: vi.fn(async () => RULES), occurrences: occurrencesOf(total), positions: positionsOf(total), eventsByIds: eventsFor, ...over }, state)
}
const flush = () => new Promise(r => setTimeout(r, 0))

describe('evidence pane', () => {
  it('renders rule breakdown and threads', async () => {
    const h = evidenceHarness()
    await shown(h)
    await flush()
    const chips = [...h.host.querySelectorAll('.sx-evidence .sx-rule')].map(c => c.textContent)
    expect(chips).toEqual(['root-paths ×3 · 85%', 'root-found ×1 · 95%'])
    expect(h.host.querySelector('.sx-evidence .sx-tids')?.textContent).toBe('tid 101')
    expect(h.host.querySelector('.sx-evidence .sx-ev-target')?.textContent).toBe('nat:libexample.so!check_env')
  })

  it('places a tick per occurrence and marks the selected one', async () => {
    const h = evidenceHarness()
    await shown(h)
    await flush()
    const ticks = [...h.host.querySelectorAll<HTMLElement>('.sx-strip .sx-tick')]
    expect(ticks).toHaveLength(4)
    expect(ticks[0].classList.contains('cur')).toBe(true)
    expect(ticks[0].title).toBe('#10 · occurrence 1 · tid 101')
    expect(ticks[0].classList.contains('cat-root')).toBe(true)
  })

  it('clicking a tick selects its occurrence', async () => {
    const h = evidenceHarness()
    await shown(h)
    await flush()
    ;(h.host.querySelectorAll<HTMLElement>('.sx-strip .sx-tick')[2]).click()
    await flush()
    const ticks = [...h.host.querySelectorAll<HTMLElement>('.sx-strip .sx-tick')]
    expect(ticks.findIndex(t => t.classList.contains('cur'))).toBe(2)
    expect(h.host.querySelector('.sx-rec.sel')?.getAttribute('data-event')).toBe('30')
  })

  it('buckets ticks beyond the strip width', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
    const h = evidenceHarness(500)
    await shown(h)
    await flush()
    const n = h.host.querySelectorAll('.sx-strip .sx-tick').length
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThanOrEqual(100)
    vi.restoreAllMocks()
  })

  it('renders steps with step index, gap line and highlighted match', async () => {
    const h = evidenceHarness()
    await shown(h)
    await flush()
    const first = h.host.querySelector('.sx-occ') as HTMLElement
    expect(first.querySelector('.sx-occ-head')?.textContent).toBe('occurrence 1 · root-found · tid 101')
    const recs = [...first.querySelectorAll('.sx-rec')]
    expect(recs.map(r => r.querySelector('.sx-step')?.textContent)).toEqual(['1/2', '2/2'])
    expect(first.querySelector('.sx-gap')?.textContent).toBe('↓ 1 rule-relevant event')
    expect(recs[1].querySelector('mark')?.textContent).toBe('/su')
    expect(recs[1].querySelector('.sx-val')?.textContent).toBe('/system/xbin/su')
    expect(recs[0].querySelector('.sx-rv')?.textContent).toBe('-2 ENOENT')
    const single = h.host.querySelectorAll('.sx-occ')[1]
    expect(single.querySelector('.sx-step')?.textContent).toBe('1')
  })

  it('requests occurrences one page at a time', async () => {
    const occ = occurrencesOf(120)
    const h = evidenceHarness(120, { occurrences: occ })
    await shown(h)
    await flush()
    expect(occ).toHaveBeenCalledTimes(1)
    expect(occ.mock.calls[0].slice(3)).toEqual([0, 50])
    expect(h.host.querySelectorAll('.sx-occ')).toHaveLength(50)
    h.host.querySelector('.sx-occs')!.dispatchEvent(new Event('scroll'))
    await flush()
    expect(occ).toHaveBeenCalledTimes(2)
    expect(occ.mock.calls[1].slice(3)).toEqual([50, 50])
    expect(h.host.querySelectorAll('.sx-occ')).toHaveLength(100)
  })

  it('shows the no-longer-matched notice', async () => {
    const h = evidenceHarness(4, {}, { tags: [{ target: 'nat:libexample.so!gone', category: 'root', source: 'heuristic', createdAt: '2026-12-01T00:00:00.000Z' }] })
    await shown(h)
    ;(h.host.querySelector('.sx-tab[data-tab="reviewed"]') as HTMLElement).click()
    await flush()
    expect(h.host.querySelector('.sx-evidence .sx-nomatch')?.textContent).toBe(
      'No enabled rule matches this target on this run any more, so there are no records to show. The tag is kept.')
  })
})

describe('record detail', () => {
  it("explains the selected record's step", async () => {
    const h = evidenceHarness()
    await shown(h)
    await flush()
    const d = h.host.querySelector('.sx-detail') as HTMLElement
    expect(d.querySelector('.sx-d-title')?.textContent).toBe('Record #10')
    expect(d.querySelector('.sx-why-row[data-k="syscall"] .sx-ok')).not.toBeNull()
    const m = d.querySelector('.sx-why-row[data-k="match"]') as HTMLElement
    expect(m.textContent).toContain('path_matches maps$')
    expect(m.querySelector('mark')?.textContent).toBe('maps')
    expect(m.querySelector('.sx-ok')).not.toBeNull()
  })

  it('highlights the attributed backtrace frame', async () => {
    const h = evidenceHarness()
    await shown(h)
    await flush()
    const d = h.host.querySelector('.sx-detail') as HTMLElement
    expect(d.querySelector('.bt .f.app')?.textContent).toContain('libexample.so!check_env+0x10')
    expect(d.querySelector('.sx-why-row[data-k="target"]')?.textContent).toContain('innermost app frame #1')
  })

  it('notes a truncated caller for an unattributed target', async () => {
    const h = evidenceHarness()
    await shown(h)
    ;(h.host.querySelectorAll<HTMLElement>('.sx-row')[2]).click()
    await flush()
    expect(h.host.querySelector('.sx-detail .sx-why-row[data-k="target"]')?.textContent).toContain('caller truncated')
  })

  it('Open in Graph calls deps.openInGraph with the record id', async () => {
    const h = evidenceHarness()
    await shown(h)
    await flush()
    ;(h.host.querySelector('.sx-detail .sx-open') as HTMLElement).click()
    await flush()
    expect(h.deps.openInGraph).toHaveBeenCalledWith(10)
    expect(h.host.querySelector('.sx-notice')).toBeNull()
  })

  it('shows the filter-hidden notice and clears on request', async () => {
    const h = evidenceHarness(4, { openInGraph: vi.fn(async () => ({ hidden: 'syscall:read' })) })
    await shown(h)
    await flush()
    ;(h.host.querySelector('.sx-detail .sx-open') as HTMLElement).click()
    await flush()
    const n = h.host.querySelector('.sx-notice') as HTMLElement
    expect(n.textContent).toContain('Hidden by the current table filter')
    expect(n.textContent).toContain('syscall:read')
    ;(n.querySelector('.sx-notice-clear') as HTMLElement).click()
    await flush()
    expect(h.deps.clearFilterAndOpen).toHaveBeenCalledWith(10)
    expect(h.host.querySelector('.sx-notice')).toBeNull()
  })

  it('renders event values as text', async () => {
    const evil = vi.fn(async (ids: number[]) => ids.map(id => evt(id, '/data/<img src=x>maps')))
    const h = evidenceHarness(4, { eventsByIds: evil })
    await shown(h)
    await flush()
    expect(h.host.querySelector('.sx-detail')?.textContent).toContain('/data/<img src=x>maps')
    expect(h.host.querySelector('.sx-evidence .sx-val')?.textContent).toBe('/data/<img src=x>maps')
    expect(h.host.querySelector('img')).toBeNull()
  })
})

describe('actions, batch and keyboard', () => {
  const key = (k: string, over: KeyboardEventInit = {}) =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...over }))
  const selectedTarget = (h: Harness) => h.host.querySelector('.sx-row.sel .sx-target')?.textContent

  // deps that behave like main: confirming adds a tag, rejecting a dismissal.
  function acting(over: Partial<SuggestViewDeps> = {}, state: { tags?: Tag[]; dismissed?: Dismissed[] } = {}): Harness {
    const h = evidenceHarness(4, over, state)
    if (!over.confirm) h.deps.confirm = vi.fn(async (items: Suggestion[]) => { for (const x of items) h.tags.push(suggestionToTag(x, 'T')) })
    if (!over.reject) h.deps.reject = vi.fn(async (items: Suggestion[]) => { for (const x of items) h.dismissed = addDismissed(h.dismissed, x.target, x.category, 'T') })
    return h
  }

  it('confirm moves the row to Reviewed and selects the next row', async () => {
    const h = acting()
    await shown(h)
    await flush()
    ;(h.host.querySelector('.sx-evidence .sx-confirm') as HTMLElement).click()
    await flush()
    expect(h.deps.confirm).toHaveBeenCalledWith([ALL[0]])
    expect(h.host.querySelectorAll('.sx-row')).toHaveLength(2)
    expect(selectedTarget(h)).toBe('nat:libexample.so!scan_maps')
    expect(h.host.querySelector('.sx-tab[data-tab="reviewed"] .sx-n')?.textContent).toBe('1')
  })

  it('reject passes the suggestion to deps.reject', async () => {
    const h = acting()
    await shown(h)
    await flush()
    key('r')
    await flush()
    expect(h.deps.reject).toHaveBeenCalledWith([ALL[0]])
    expect(selectedTarget(h)).toBe('nat:libexample.so!scan_maps')
  })

  it('selects the previous row after acting on the last one', async () => {
    const h = acting()
    await shown(h)
    await flush()
    key('j'); key('j')
    expect(selectedTarget(h)).toBe('unattributed debugger checks (caller truncated)')
    key('c')
    await flush()
    expect(selectedTarget(h)).toBe('nat:libexample.so!scan_maps')
  })

  it('batch confirm sends every selected row in one call', async () => {
    const h = acting()
    await shown(h)
    await flush()
    key('x'); key('j'); key('x')
    expect(h.host.querySelectorAll('.sx-row.batch')).toHaveLength(2)
    expect(h.host.querySelector('.sx-evidence .sx-batch-n')?.textContent).toBe('2 selected')
    ;(h.host.querySelector('.sx-evidence .sx-confirm-all') as HTMLElement).click()
    await flush()
    expect(h.deps.confirm).toHaveBeenCalledTimes(1)
    expect(h.deps.confirm).toHaveBeenCalledWith([ALL[0], ALL[1]])
    expect(h.host.querySelectorAll('.sx-row')).toHaveLength(1)
    expect(h.host.querySelectorAll('.sx-row.batch')).toHaveLength(0)
  })

  it('undo asks first when the tag has a note', async () => {
    const tagged: Tag = { ...suggestionToTag(ALL[0], '2026-12-01T00:00:00.000Z'), note: 'checked by hand' }
    const h = acting({}, { tags: [tagged] })
    await shown(h)
    ;(h.host.querySelector('.sx-tab[data-tab="reviewed"]') as HTMLElement).click()
    await flush()
    ;(h.host.querySelector('.sx-evidence .sx-undo') as HTMLElement).click()
    expect(h.deps.undo).not.toHaveBeenCalled()
    expect(h.host.querySelector('.sx-undo-confirm')?.textContent).toContain('This tag has a note; undo removes it')
    ;(h.host.querySelector('.sx-undo-yes') as HTMLElement).click()
    await flush()
    expect(h.deps.undo).toHaveBeenCalledTimes(1)
    expect((h.deps.undo as ReturnType<typeof vi.fn>).mock.calls[0][0][0]).toMatchObject({ target: ALL[0].target, state: 'confirmed' })
  })

  it('undo without a note acts at once from the keyboard', async () => {
    const h = acting({}, { dismissed: [{ target: ALL[1].target, category: 'hook', dismissedAt: 'T' }] })
    await shown(h)
    ;(h.host.querySelector('.sx-tab[data-tab="reviewed"]') as HTMLElement).click()
    await flush()
    key('u')
    await flush()
    expect(h.deps.undo).toHaveBeenCalledTimes(1)
  })

  it('refresh keeps the selection when the row survives and falls back otherwise', async () => {
    let list = ALL
    const h = acting({ suggest: vi.fn(async () => list) })
    const view = await shown(h)
    await flush()
    ;(h.host.querySelectorAll<HTMLElement>('.sx-row')[1]).click()
    await flush()
    await view.refresh()
    await flush()
    expect(selectedTarget(h)).toBe('nat:libexample.so!scan_maps')
    list = [ALL[0], ALL[2]]
    await view.refresh()
    await flush()
    expect(selectedTarget(h)).toBe('nat:libexample.so!check_env')
  })

  it('refresh keeps the selected record', async () => {
    const h = acting()
    const view = await shown(h)
    await flush()
    key('ArrowDown')
    expect(h.host.querySelector('.sx-rec.sel')?.getAttribute('data-event')).toBe('14')
    await view.refresh()
    await flush()
    expect(h.host.querySelector('.sx-rec.sel')?.getAttribute('data-event')).toBe('14')
  })

  it('arrow keys walk the records and Ctrl+Enter opens the selected one', async () => {
    const h = acting()
    await shown(h)
    await flush()
    key('ArrowDown'); key('ArrowDown')
    expect(h.host.querySelector('.sx-rec.sel')?.getAttribute('data-event')).toBe('20')
    key('ArrowUp')
    expect(h.host.querySelector('.sx-rec.sel')?.getAttribute('data-event')).toBe('14')
    key('Enter', { ctrlKey: true })
    await flush()
    expect(h.deps.openInGraph).toHaveBeenCalledWith(14)
  })

  it('f opens the filter popup and Escape closes it', async () => {
    const h = acting()
    await shown(h)
    key('f')
    expect(h.host.querySelector('.sx-pop')).not.toBeNull()
    key('Escape')
    expect(h.host.querySelector('.sx-pop')).toBeNull()
  })

  it('keys do nothing while the view is inactive', async () => {
    const h = acting()
    const view = await shown(h)
    await flush()
    view.setActive(false)
    key('c'); key('j')
    await flush()
    expect(h.deps.confirm).not.toHaveBeenCalled()
  })

  it('shows the key footer', async () => {
    const h = acting()
    await shown(h)
    expect(h.host.querySelector('.sx-foot')?.textContent).toBe(
      'j/k suggestion · ↑/↓ record · c confirm · r reject · u undo · x select · f filter · Ctrl+Enter open in Graph')
  })
})

describe('final review fixes', () => {
  const key = (k: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
  const selEvent = (h: Harness) => h.host.querySelector('.sx-rec.sel')?.getAttribute('data-event')

  it('clicking a far tick loads only the page holding it', async () => {
    const occ = occurrencesOf(500)
    const h = evidenceHarness(500, { occurrences: occ, positions: positionsOf(500) })
    await shown(h)
    await flush()
    ;(h.host.querySelectorAll<HTMLElement>('.sx-strip .sx-tick')[420]).click()
    await flush()
    expect(occ.mock.calls.map(c => c[3])).toEqual([0, 400])
    expect(selEvent(h)).toBe('4210')
    expect(h.host.querySelector('.sx-occ .sx-occ-head')?.textContent).toContain('occurrence 401 ')
    const list = h.host.querySelector('.sx-occs') as HTMLElement
    list.dispatchEvent(new Event('scroll'))
    await flush()
    expect(occ.mock.calls.map(c => c[3])).toContain(350)
    expect(h.host.querySelector('.sx-occ .sx-occ-head')?.textContent).toContain('occurrence 351 ')
    expect(selEvent(h)).toBe('4210')
  })

  it('returning to the view keeps the record without re-reading the evidence', async () => {
    const occ = occurrencesOf(4)
    const h = evidenceHarness(4, { occurrences: occ })
    const view = await shown(h)
    await flush()
    key('ArrowDown'); key('ArrowDown')
    expect(selEvent(h)).toBe('20')
    view.setActive(false)
    view.setActive(true)
    await view.refresh()
    await flush()
    expect(occ).toHaveBeenCalledTimes(1)
    expect(selEvent(h)).toBe('20')
  })

  it('restores the occurrence list scroll when the view comes back', async () => {
    const h = evidenceHarness()
    const view = await shown(h)
    await flush()
    const list = h.host.querySelector('.sx-occs') as HTMLElement
    list.scrollTop = 120
    view.setActive(false)
    list.scrollTop = 0
    view.setActive(true)
    expect(list.scrollTop).toBe(120)
  })

  it('a rebuild keeps the selected record by event id', async () => {
    let shift = 0
    const base = occurrencesOf(4)
    const occ = vi.fn(async (r: number, t: string, c: string, o: number, l: number) => {
      const p = await base(r, t, c, o, l)
      return { ...p, items: p.items.map(x => ({ ...x, occ: x.occ + shift })) }
    })
    const basePos = positionsOf(4)
    const pos = vi.fn(async () => {
      const p = await basePos()
      return { ...p, points: p.points.map(x => ({ ...x, occ: x.occ + shift })) }
    })
    let rules = RULES
    const h = evidenceHarness(4, { occurrences: occ, positions: pos, rules: vi.fn(async () => rules) })
    const view = await shown(h)
    await flush()
    key('ArrowDown'); key('ArrowDown')
    expect(selEvent(h)).toBe('20')
    shift = 100
    rules = RULES.map(r => ({ ...r, maxGap: 9 }))
    await view.refresh()
    await flush()
    expect(occ).toHaveBeenCalledTimes(2)
    expect(selEvent(h)).toBe('20')
  })

  it("never shows another run's record after a run switch", async () => {
    let rid = 1
    let releaseRun1!: () => void
    const run1Events = new Promise<void>(r => { releaseRun1 = r })
    let releaseRun2!: () => void
    const run2Page = new Promise<void>(r => { releaseRun2 = r })
    const base = occurrencesOf(4)
    const h = evidenceHarness(4, {
      runId: () => rid,
      occurrences: vi.fn(async (r: number, t: string, c: string, o: number, l: number) => {
        if (r === 2) await run2Page
        return base(r, t, c, o, l)
      }),
      eventsByIds: vi.fn(async (ids: number[], r: number) => {
        if (r === 1) await run1Events
        return ids.map(id => evt(id, `/run${r}/maps`))
      }),
    })
    const view = await shown(h)
    await flush()
    rid = 2
    view.reset()
    const second = view.refresh()
    await flush()
    releaseRun1()
    await flush()
    releaseRun2()
    await second
    await flush()
    expect(h.host.querySelector('.sx-evidence .sx-val')?.textContent).toBe('/run2/maps')
  })
})
