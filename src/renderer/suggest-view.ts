// The full-screen Suggestions view: list | evidence | detail. It replaces the
// old Suggestions modal. Everything it shows comes through `deps`, so the view
// is testable without Electron; the pure decisions (what is open, reviewed,
// filtered) live in suggest-model.
import { targetLabel, type Tag, type Dismissed, type RaspCategory } from '@shared/project-store'
import type { Rule, Suggestion } from '@shared/rasp-heuristics'
import type { SyscallEvent } from '@shared/events'
import type { EvidencePositions, MatchIndexEntry, OccurrencePage } from '@shared/suggest-evidence'
import {
  openItems, reviewedItems, applyOpenFilter, applyReviewedFilter, isDefaultFilter, firedRules, DEFAULT_FILTER,
  type OpenItem, type ReviewedItem, type SuggestFilter,
} from './suggest-model'
import { buildFilterPop, type FilterPop } from './suggest-filter-pop'

export interface SuggestViewDeps {
  runId(): number | undefined
  suggest(runId: number): Promise<Suggestion[]>
  index(runId: number): Promise<MatchIndexEntry[]>
  occurrences(runId: number, target: string, category: RaspCategory, offset: number, limit: number): Promise<OccurrencePage>
  positions(runId: number, target: string, category: RaspCategory): Promise<EvidencePositions>
  eventsByIds(ids: number[], runId: number): Promise<SyscallEvent[]>
  rules(runId: number): Promise<Rule[]>          // effective, enabled
  tags(): Tag[]
  dismissed(): Dismissed[]
  confirm(items: Suggestion[]): Promise<void>
  reject(items: Suggestion[]): Promise<void>
  undo(items: ReviewedItem[]): Promise<void>
  openInGraph(eventId: number): Promise<'opened' | { hidden: string }>
  clearFilterAndOpen(eventId: number): Promise<void>
}

export interface SuggestViewApi {
  refresh(): Promise<void>
  reset(): void
  setActive(active: boolean): void
}

type Tab = 'open' | 'reviewed'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

const pct = (c: number): string => `${Math.round(c * 100)}%`
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
export const pairKey = (target: string, category: string): string => `${target}\u0000${category}`

const SVG_NS = 'http://www.w3.org/2000/svg'
function icon(id: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'ic')
  svg.setAttribute('viewBox', '0 0 24 24')
  const use = document.createElementNS(SVG_NS, 'use')
  use.setAttribute('href', `#${id}`)
  svg.appendChild(use)
  return svg
}

function chip(category: RaspCategory): HTMLElement {
  return el('span', `cat-chip cat-${category}`, category.toUpperCase())
}

function when(iso: string | undefined): string {
  if (iso === undefined) return 'no date'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

export function createSuggestView(host: HTMLElement, deps: SuggestViewDeps): SuggestViewApi {
  // ---- state ---------------------------------------------------------------
  let active = false
  let epoch = 0
  let tab: Tab = 'open'
  let runId: number | undefined
  let all: Suggestion[] = []
  let index: MatchIndexEntry[] = []
  let rules: Rule[] = []
  const filters: Record<Tab, SuggestFilter> = { open: { ...DEFAULT_FILTER }, reviewed: { ...DEFAULT_FILTER } }
  const selected: Record<Tab, string | null> = { open: null, reviewed: null }

  // ---- skeleton --------------------------------------------------------------
  host.innerHTML = ''
  host.classList.add('sx')
  const top = el('div', 'sx-top')
  const tabBtn = (t: Tab, label: string): HTMLButtonElement => {
    const b = el('button', 'sx-tab')
    b.dataset.tab = t
    b.append(el('span', 'sx-tab-l', label), el('span', 'sx-n', '0'))
    b.onclick = () => { if (tab !== t) { closePop(); tab = t; render() } }
    return b
  }
  const openTab = tabBtn('open', 'Open')
  const reviewedTab = tabBtn('reviewed', 'Reviewed')
  const progress = el('span', 'sx-progress')
  const bar = el('span', 'sx-bar')
  const barFill = el('i')
  bar.appendChild(barFill)
  top.append(openTab, reviewedTab, el('span', 'sx-grow'), progress, bar)

  const body = el('div', 'sx-body')
  const list = el('div', 'sx-list')
  const listHead = el('div', 'sx-list-head')
  const listTitle = el('span', 'sx-title')
  const listCount = el('span', 'sx-count')
  const funnel = el('button', 'sx-funnel')
  funnel.type = 'button'
  funnel.title = 'Filter & sort (f)'
  funnel.setAttribute('aria-label', 'Filter and sort')
  funnel.appendChild(icon('i-funnel'))
  funnel.onclick = () => { if (pop) closePop(); else openPop() }
  listHead.append(listTitle, listCount, el('span', 'sx-grow'), funnel)
  const rows = el('div', 'sx-rows')
  list.append(listHead, rows)
  const evidence = el('div', 'sx-evidence')
  const detail = el('div', 'sx-detail')
  body.append(list, evidence, detail)

  const message = el('div', 'sx-message hidden')
  host.append(top, body, message)

  // ---- filter popup ------------------------------------------------------------
  let pop: FilterPop | null = null
  let shownCount = { shown: 0, total: 0 }

  function openPop(): void {
    if (pop || runId === undefined) return
    const t = tab
    pop = buildFilterPop({
      tab: t,
      filter: () => filters[t],
      set: f => { filters[t] = f; render(); pop?.sync() },
      rules: firedRules(index),
      count: () => shownCount,
    })
    list.appendChild(pop.el)
    funnel.classList.add('open')
    document.addEventListener('mousedown', onOutside, true)
    document.addEventListener('keydown', onPopKey, true)
  }

  function closePop(): void {
    if (!pop) return
    pop.el.remove()
    pop = null
    funnel.classList.remove('open')
    document.removeEventListener('mousedown', onOutside, true)
    document.removeEventListener('keydown', onPopKey, true)
  }

  function onOutside(e: MouseEvent): void {
    const t = e.target as Node
    if (pop && !pop.el.contains(t) && !funnel.contains(t)) closePop()
  }

  function onPopKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && pop) { e.stopPropagation(); closePop(); funnel.focus() }
  }

  // ---- helpers ---------------------------------------------------------------
  function showMessage(text: string | null): void {
    message.classList.toggle('hidden', text === null)
    message.textContent = text ?? ''
    body.classList.toggle('hidden', text !== null)
    top.classList.toggle('hidden', text !== null)
  }

  function currentOpen(): OpenItem[] { return openItems(all, index, deps.tags(), deps.dismissed()) }
  function currentReviewed(): ReviewedItem[] { return reviewedItems(deps.tags(), deps.dismissed(), index) }

  function paintSkeleton(): void {
    showMessage(null)
    rows.innerHTML = ''
    listTitle.textContent = tab === 'open' ? 'Suggestions' : 'Reviewed'
    listCount.textContent = ''
    for (const w of ['62%', '48%', '70%', '54%', '40%']) {
      const r = el('div', 'sx-skel')
      const a = el('span', 'sk')
      a.style.width = w
      const b = el('span', 'sk')
      b.style.width = '36%'
      r.append(a, b)
      rows.appendChild(r)
    }
    evidence.innerHTML = ''
    detail.innerHTML = ''
  }

  // ---- render ----------------------------------------------------------------
  function render(): void {
    if (runId === undefined) { showMessage('Please load a run first.'); return }
    showMessage(null)
    const open = currentOpen()
    const reviewed = currentReviewed()
    openTab.classList.toggle('on', tab === 'open')
    reviewedTab.classList.toggle('on', tab === 'reviewed')
    openTab.querySelector('.sx-n')!.textContent = String(open.length)
    reviewedTab.querySelector('.sx-n')!.textContent = String(reviewed.length)
    const total = open.length + reviewed.length
    progress.textContent = `${reviewed.length} / ${total} reviewed`
    barFill.style.width = total === 0 ? '0%' : `${(reviewed.length / total) * 100}%`

    listTitle.textContent = tab === 'open' ? 'Suggestions' : 'Reviewed'
    funnel.classList.toggle('active', !isDefaultFilter(filters[tab]))
    rows.innerHTML = ''
    if (tab === 'open') renderOpenList(open)
    else renderReviewedList(reviewed)
  }

  function renderOpenList(open: OpenItem[]): void {
    const shown = applyOpenFilter(open, filters.open)
    shownCount = { shown: shown.length, total: open.length }
    listCount.textContent = shown.length === open.length ? String(open.length) : `${shown.length} of ${open.length}`
    if (shown.length === 0) {
      rows.appendChild(el('div', 'sx-empty', open.length === 0
        ? 'No open suggestions - the rules found nothing on this run, or every suggestion has been reviewed.'
        : 'No suggestion matches the current filter.'))
      selected.open = null
      return
    }
    const keys = shown.map(i => pairKey(i.s.target, i.s.category))
    if (selected.open === null || !keys.includes(selected.open)) selected.open = keys[0]
    for (const item of shown) {
      const key = pairKey(item.s.target, item.s.category)
      const r = el('div', 'sx-row')
      r.dataset.key = key
      if (key === selected.open) r.classList.add('sel')
      const line = el('div', 'sx-line')
      line.append(chip(item.s.category), el('span', 'sx-target', targetLabel(item.s.target)))
      const meta = el('div', 'sx-meta', `${pct(item.s.confidence)} · ${item.s.occurrences}x · ${plural(item.rules.length, 'rule')}`)
      r.append(line, meta)
      r.onclick = () => select('open', key)
      rows.appendChild(r)
    }
  }

  function renderReviewedList(reviewed: ReviewedItem[]): void {
    const shown = applyReviewedFilter(reviewed, filters.reviewed)
    shownCount = { shown: shown.length, total: reviewed.length }
    listCount.textContent = shown.length === reviewed.length ? String(reviewed.length) : `${shown.length} of ${reviewed.length}`
    if (shown.length === 0) {
      rows.appendChild(el('div', 'sx-empty', reviewed.length === 0
        ? 'Nothing reviewed yet. Confirmed and rejected suggestions appear here.'
        : 'No reviewed item matches the current filter.'))
      selected.reviewed = null
      return
    }
    const keys = shown.map(i => pairKey(i.target, i.category))
    if (selected.reviewed === null || !keys.includes(selected.reviewed)) selected.reviewed = keys[0]
    for (const item of shown) {
      const key = pairKey(item.target, item.category)
      const r = el('div', `sx-row ${item.state}`)
      r.dataset.key = key
      if (key === selected.reviewed) r.classList.add('sel')
      const line = el('div', 'sx-line')
      line.append(chip(item.category), el('span', 'sx-target', targetLabel(item.target)))
      const meta = el('div', 'sx-meta')
      meta.append(el('span', `sx-state ${item.state}`, item.state), el('span', 'sx-when', when(item.at)))
      if (!item.matched) meta.append(el('span', 'sx-gone', 'no longer matched'))
      r.append(line, meta)
      r.onclick = () => select('reviewed', key)
      rows.appendChild(r)
    }
  }

  function select(t: Tab, key: string): void {
    selected[t] = key
    for (const r of rows.querySelectorAll<HTMLElement>('.sx-row')) r.classList.toggle('sel', r.dataset.key === key)
  }

  // ---- api -------------------------------------------------------------------
  async function refresh(): Promise<void> {
    if (!active) return
    const my = ++epoch
    runId = deps.runId()
    if (runId === undefined) { render(); return }
    if (all.length === 0 && index.length === 0) paintSkeleton()
    try {
      const rid = runId
      const [s, ix, rs] = await Promise.all([deps.suggest(rid), deps.index(rid), deps.rules(rid)])
      if (my !== epoch) return
      all = s
      index = ix
      rules = rs
    } catch (e) {
      if (my !== epoch) return
      console.error('suggestions: refresh failed', e)
      all = []
      index = []
    }
    render()
  }

  function reset(): void {
    closePop()
    epoch++
    tab = 'open'
    all = []
    index = []
    rules = []
    filters.open = { ...DEFAULT_FILTER }
    filters.reviewed = { ...DEFAULT_FILTER }
    selected.open = null
    selected.reviewed = null
  }

  // Keys and refreshes only run while the view is on screen; showView calls
  // refresh() right after activating it.
  function setActive(on: boolean): void {
    active = on
    if (!on) closePop()
  }

  return { refresh, reset, setActive }
}
