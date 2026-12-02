// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSuggestView, type SuggestViewDeps } from '../src/renderer/suggest-view'
import type { Suggestion } from '../src/shared/rasp-heuristics'
import type { Tag, Dismissed } from '../src/shared/project-store'
import type { MatchIndexEntry } from '../src/shared/suggest-evidence'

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
