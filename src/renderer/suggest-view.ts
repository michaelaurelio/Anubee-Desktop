// The full-screen Suggestions view: list | evidence | detail. It replaces the
// old Suggestions modal. Everything it shows comes through `deps`, so the view
// is testable without Electron; the pure decisions (what is open, reviewed,
// filtered) live in suggest-model.
import { targetLabel, type Tag, type Dismissed, type RaspCategory } from '@shared/project-store'
import type { Rule, Suggestion } from '@shared/rasp-heuristics'
import type { SyscallEvent } from '@shared/events'
import type { EvidenceOccurrence, EvidencePositions, MatchIndexEntry, OccurrencePage, RuleCount } from '@shared/suggest-evidence'
import {
  openItems, reviewedItems, applyOpenFilter, applyReviewedFilter, isDefaultFilter, firedRules, DEFAULT_FILTER,
  type OpenItem, type ReviewedItem, type SuggestFilter,
} from './suggest-model'
import { buildFilterPop, type FilterPop } from './suggest-filter-pop'
import { occurrenceEl, stripTicks, tickEl, tickTitle } from './suggest-evidence-pane'
import { renderRecordDetail } from './suggest-detail-pane'
import { keyAction } from './suggest-keys'
import { isModalOpen } from './modal'

// Occurrences fetched per page; the next page loads when the list is scrolled to its end.
const PAGE = 50
// eventsByIds' per-call cap in main.
const EVENTS_PER_CALL = 500

// What the evidence pane is showing: one list item, from either tab.
interface Subject {
  key: string                 // tab + pair, so the same pair on the other tab reloads
  target: string
  category: RaspCategory
  rules: RuleCount[]
  tids: number[]
  matched: boolean
  state?: ReviewedItem['state']
}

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
  const batch: Record<Tab, Set<string>> = { open: new Set(), reviewed: new Set() }
  let shownKeys: string[] = []      // the current tab's visible rows, in order
  let busy = false                  // a confirm / reject / undo is being persisted
  let undoPrompt: ReviewedItem[] | null = null

  // ---- skeleton --------------------------------------------------------------
  host.innerHTML = ''
  host.classList.add('sx')
  const top = el('div', 'sx-top')
  const tabBtn = (t: Tab, label: string): HTMLButtonElement => {
    const b = el('button', 'sx-tab')
    b.dataset.tab = t
    b.append(el('span', 'sx-tab-l', label), el('span', 'sx-n', '0'))
    b.onclick = () => { if (tab !== t) { closePop(); undoPrompt = null; tab = t; render() } }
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
  const evHead = el('div', 'sx-ev-head')
  const evRules = el('div', 'sx-ev-rules')
  const stripWrap = el('div', 'sx-strip-wrap')
  const strip = el('div', 'sx-strip')
  stripWrap.appendChild(strip)
  const occList = el('div', 'sx-occs')
  evidence.append(evHead, evRules, stripWrap, occList)
  const detail = el('div', 'sx-detail')
  body.append(list, evidence, detail)

  const message = el('div', 'sx-message hidden')
  const foot = el('div', 'sx-foot',
    'j/k suggestion · ↑/↓ record · c confirm · r reject · u undo · x select · f filter · Ctrl+Enter open in Graph')
  host.append(top, body, message, foot)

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

  // ---- evidence ---------------------------------------------------------------
  let subject: Subject | null = null
  let occs: EvidenceOccurrence[] = []
  let occTotal = 0
  let positions: EvidencePositions | null = null
  const events = new Map<number, SyscallEvent>()
  let selOcc: number | null = null
  let selEvent: number | null = null
  let evEpoch = 0
  let evDirty = true          // set by refresh(): the next render re-reads evidence
  let loadingMore: Promise<void> | null = null

  const ruleById = (id: string): Rule | undefined => rules.find(r => r.id === id)

  async function fetchEvents(items: EvidenceOccurrence[], rid: number): Promise<void> {
    const ids = [...new Set(items.flatMap(o => o.steps.map(s => s.eventId)))].filter(id => !events.has(id))
    for (let i = 0; i < ids.length; i += EVENTS_PER_CALL) {
      for (const e of await deps.eventsByIds(ids.slice(i, i + EVENTS_PER_CALL), rid)) events.set(e.id, e)
    }
  }

  function clearEvidence(): void {
    evEpoch++
    subject = null
    occs = []
    occTotal = 0
    positions = null
    selOcc = null
    selEvent = null
    evHead.innerHTML = ''
    evRules.innerHTML = ''
    strip.innerHTML = ''
    stripWrap.classList.add('hidden')
    occList.innerHTML = ''
    renderDetail()
  }

  // Point the evidence pane at `next`, re-reading only when the subject changed
  // or a refresh marked the data stale. A refresh keeps the selected record when
  // its occurrence is still in the first page.
  function syncEvidence(next: Subject | null): void {
    if (next === null) { clearEvidence(); return }
    if (subject && subject.key === next.key && !evDirty) { subject = next; paintHead(); return }
    const keep = subject && subject.key === next.key ? { occ: selOcc, event: selEvent } : null
    evDirty = false
    void loadEvidence(next, keep)
  }

  async function loadEvidence(next: Subject, keep: { occ: number | null; event: number | null } | null): Promise<void> {
    const my = ++evEpoch
    subject = next
    occs = []
    occTotal = 0
    positions = null
    events.clear()
    loadingMore = null
    selOcc = null
    selEvent = null
    paintHead()
    strip.innerHTML = ''
    occList.innerHTML = ''
    renderDetail()
    if (!next.matched) {
      stripWrap.classList.add('hidden')
      occList.appendChild(el('div', 'sx-nomatch',
        'No enabled rule matches this target on this run any more, so there are no records to show. ' +
        (next.state === 'rejected' ? 'The dismissal is kept.' : 'The tag is kept.')))
      return
    }
    stripWrap.classList.remove('hidden')
    const rid = runId
    if (rid === undefined) return
    try {
      const [page, pos] = await Promise.all([
        deps.occurrences(rid, next.target, next.category, 0, PAGE),
        deps.positions(rid, next.target, next.category),
      ])
      await fetchEvents(page.items, rid)
      if (my !== evEpoch) return
      occs = page.items
      occTotal = page.total
      positions = pos
    } catch (e) {
      if (my !== evEpoch) return
      console.error('suggestions: evidence read failed', e)
      occList.appendChild(el('div', 'sx-empty', 'Could not read the records for this suggestion.'))
      return
    }
    const kept = keep?.occ !== null && keep?.occ !== undefined ? occs.find(o => o.occ === keep.occ) : undefined
    const first = kept ?? occs[0]
    if (first) {
      selOcc = first.occ
      selEvent = kept && keep?.event !== null && first.steps.some(s => s.eventId === keep?.event)
        ? keep!.event : first.steps[0]?.eventId ?? null
    }
    paintStrip()
    appendOccurrences(occs, 0)
    markSelection()
    renderDetail()
  }

  function paintHead(): void {
    evHead.innerHTML = ''
    evRules.innerHTML = ''
    if (!subject) return
    evHead.append(chip(subject.category), el('span', 'sx-ev-target', targetLabel(subject.target)), el('span', 'sx-grow'))
    evHead.appendChild(actionsEl())
    if (undoPrompt) evHead.appendChild(undoPromptEl(undoPrompt))
    for (const r of subject.rules) {
      const rule = ruleById(r.ruleId)
      evRules.appendChild(el('span', 'sx-rule', `${r.ruleId} ×${r.occurrences}${rule ? ` · ${pct(rule.confidence)}` : ''}`))
    }
    if (subject.tids.length) evRules.appendChild(el('span', 'sx-tids', `tid ${subject.tids.join(', ')}`))
  }

  function paintStrip(): void {
    strip.innerHTML = ''
    if (!positions || !subject) return
    const ticks = stripTicks(positions, strip.clientWidth || 600)
    const curIndex = positions.points.findIndex(p => p.occ === selOcc)
    for (const t of ticks) {
      const p = positions.points[t.index]
      const cur = curIndex >= t.index && curIndex <= t.index + t.more
      const tick = tickEl(t, subject.category, tickTitle(p.eventId, t.index + 1, p.tid, t.more), cur)
      tick.onclick = () => { void selectOccurrenceAt(t.index) }
      strip.appendChild(tick)
    }
  }

  function appendOccurrences(items: EvidenceOccurrence[], startIndex: number): void {
    items.forEach((o, i) => {
      const box = occurrenceEl(o, startIndex + i + 1, ruleById(o.ruleId), events)
      for (const r of box.querySelectorAll<HTMLElement>('.sx-rec')) {
        r.onclick = () => selectRecord(Number(r.dataset.occ), Number(r.dataset.event))
      }
      occList.appendChild(box)
    })
  }

  function markSelection(): void {
    for (const r of occList.querySelectorAll<HTMLElement>('.sx-rec')) {
      r.classList.toggle('sel', Number(r.dataset.occ) === selOcc && Number(r.dataset.event) === selEvent)
    }
    for (const b of occList.querySelectorAll<HTMLElement>('.sx-occ')) b.classList.toggle('sel', Number(b.dataset.occ) === selOcc)
    paintStrip()
  }

  function selectRecord(occ: number, eventId: number): void {
    if (eventId !== selEvent) notice = null
    selOcc = occ
    selEvent = eventId
    markSelection()
    occList.querySelector<HTMLElement>('.sx-rec.sel')?.scrollIntoView?.({ block: 'nearest' })
    renderDetail()
  }

  function loadMore(): Promise<void> {
    if (loadingMore) return loadingMore
    if (!subject || runId === undefined || occs.length >= occTotal) return Promise.resolve()
    const my = evEpoch
    const rid = runId
    const s = subject
    const start = occs.length
    loadingMore = (async () => {
      try {
        const page = await deps.occurrences(rid, s.target, s.category, start, PAGE)
        await fetchEvents(page.items, rid)
        if (my !== evEpoch) return
        occs = occs.concat(page.items)
        occTotal = page.total
        appendOccurrences(page.items, start)
        markSelection()
      } catch (e) {
        console.error('suggestions: evidence page failed', e)
      } finally {
        if (my === evEpoch) loadingMore = null
      }
    })()
    return loadingMore
  }

  // A strip tick can point past the loaded pages; load up to it first.
  async function selectOccurrenceAt(index: number): Promise<void> {
    const my = evEpoch
    while (occs.length <= index && occs.length < occTotal && my === evEpoch) {
      const before = occs.length
      await loadMore()
      if (occs.length === before) break
    }
    if (my !== evEpoch) return
    const o = occs[index]
    if (o) selectRecord(o.occ, o.steps[0].eventId)
  }

  occList.addEventListener('scroll', () => {
    if (occList.scrollTop + occList.clientHeight >= occList.scrollHeight - 40) void loadMore()
  })

  // ---- detail -----------------------------------------------------------------
  // Open in Graph's "hidden by the table filter" answer, for the record it was asked about.
  let notice: { eventId: number; hidden: string } | null = null

  function renderDetail(): void {
    if (!subject || selEvent === null || selOcc === null) { detail.innerHTML = ''; return }
    const eventId = selEvent
    const o = occs.find(x => x.occ === selOcc)
    const st = o?.steps.find(x => x.eventId === eventId)
    const rule = o ? ruleById(o.ruleId) : undefined
    renderRecordDetail(detail, {
      eventId,
      event: events.get(eventId),
      step: st !== undefined ? rule?.steps[st.step] : undefined,
      target: subject.target,
      hidden: notice?.eventId === eventId ? notice.hidden : null,
      onOpen: () => { void openInGraph() },
      onClearAndOpen: () => {
        notice = null
        renderDetail()
        void deps.clearFilterAndOpen(eventId)
      },
      onDismissNotice: () => { notice = null; renderDetail() },
    })
  }

  async function openInGraph(): Promise<void> {
    const eventId = selEvent
    if (eventId === null) return
    const r = await deps.openInGraph(eventId)
    notice = r === 'opened' ? null : { eventId, hidden: r.hidden }
    if (selEvent === eventId) renderDetail()
  }

  // ---- actions ----------------------------------------------------------------
  function pruneBatch(t: Tab, keys: string[]): void {
    for (const k of [...batch[t]]) if (!keys.includes(k)) batch[t].delete(k)
  }

  function button(cls: string, label: string, onClick: () => void, title?: string): HTMLButtonElement {
    const b = el('button', `btn ${cls}`, label)
    b.type = 'button'
    if (title) b.title = title
    b.onclick = onClick
    return b
  }

  // Confirm / Reject on Open, Undo on Reviewed; the batch versions while rows
  // are batched with x.
  function actionsEl(): HTMLElement {
    const box = el('span', 'sx-ev-actions')
    const n = batch[tab].size
    if (n > 0) {
      box.appendChild(el('span', 'sx-batch-n', `${n} selected`))
      if (tab === 'open') {
        box.append(button('sx-confirm-all', 'Confirm all', () => { void act('confirm') }),
          button('sx-reject-all', 'Reject all', () => { void act('reject') }))
      } else {
        box.appendChild(button('sx-undo-all', 'Undo all', () => { void act('undo') }))
      }
      return box
    }
    if (tab === 'open') {
      box.append(button('sx-confirm', 'Confirm', () => { void act('confirm') }, 'Confirm (c)'),
        button('sx-reject', 'Reject', () => { void act('reject') }, 'Reject (r)'))
    } else {
      box.appendChild(button('sx-undo', 'Undo', () => { void act('undo') }, 'Undo (u)'))
    }
    return box
  }

  function undoPromptEl(items: ReviewedItem[]): HTMLElement {
    const p = el('div', 'sx-undo-confirm')
    p.appendChild(el('span', undefined, items.length === 1
      ? 'This tag has a note; undo removes it.'
      : 'Some of these tags have notes; undo removes them.'))
    p.append(button('sx-undo-yes', 'Undo anyway', () => { void act('undo', true) }),
      button('ghost sx-undo-no', 'Cancel', () => { undoPrompt = null; paintHead() }))
    return p
  }

  // After acting on `gone`, the row to land on: the next visible row that is not
  // gone, else the nearest one before it.
  function nextAfter(gone: Set<string>): string | null {
    const cur = selected[tab]
    if (cur !== null && !gone.has(cur)) return cur
    const i = cur === null ? -1 : shownKeys.indexOf(cur)
    for (let j = i + 1; j < shownKeys.length; j++) if (!gone.has(shownKeys[j])) return shownKeys[j]
    for (let j = i - 1; j >= 0; j--) if (!gone.has(shownKeys[j])) return shownKeys[j]
    return null
  }

  async function act(kind: 'confirm' | 'reject' | 'undo', noteOk = false): Promise<void> {
    if (busy || runId === undefined) return
    const t = tab
    if ((kind === 'undo') !== (t === 'reviewed')) return
    const keys = batch[t].size > 0 ? [...batch[t]] : selected[t] !== null ? [selected[t]!] : []
    if (keys.length === 0) return
    const gone = new Set(keys)
    busy = true
    try {
      if (kind === 'undo') {
        const items = currentReviewed().filter(i => gone.has(pairKey(i.target, i.category)))
        if (!noteOk && items.some(i => i.state === 'confirmed' && i.note)) {
          undoPrompt = items
          paintHead()
          return
        }
        undoPrompt = null
        await deps.undo(items)
      } else {
        const items = currentOpen().filter(i => gone.has(pairKey(i.s.target, i.s.category))).map(i => i.s)
        await (kind === 'confirm' ? deps.confirm(items) : deps.reject(items))
      }
    } catch (e) {
      console.error(`suggestions: ${kind} failed`, e)
      return
    } finally {
      busy = false
    }
    const next = nextAfter(gone)
    batch[t].clear()
    selected[t] = next
    render()
  }

  function toggleBatch(): void {
    const key = selected[tab]
    if (key === null) return
    if (batch[tab].has(key)) batch[tab].delete(key)
    else batch[tab].add(key)
    for (const r of rows.querySelectorAll<HTMLElement>('.sx-row')) r.classList.toggle('batch', batch[tab].has(r.dataset.key!))
    undoPrompt = null
    paintHead()
  }

  function moveRow(step: number): void {
    if (shownKeys.length === 0) return
    const i = selected[tab] === null ? -1 : shownKeys.indexOf(selected[tab]!)
    const j = Math.min(shownKeys.length - 1, Math.max(0, i + step))
    if (j === i) return
    select(tab, shownKeys[j])
    rows.querySelector<HTMLElement>('.sx-row.sel')?.scrollIntoView?.({ block: 'nearest' })
  }

  async function moveRecord(step: number): Promise<void> {
    const flat = (): { occ: number; eventId: number }[] => occs.flatMap(o => o.steps.map(s => ({ occ: o.occ, eventId: s.eventId })))
    let list = flat()
    const i = list.findIndex(r => r.occ === selOcc && r.eventId === selEvent)
    if (step > 0 && i === list.length - 1 && occs.length < occTotal) {
      await loadMore()
      list = flat()
    }
    const j = Math.min(list.length - 1, Math.max(0, i + step))
    if (j < 0 || j === i) return
    selectRecord(list[j].occ, list[j].eventId)
  }

  function onKey(e: KeyboardEvent): void {
    if (!active || !host.isConnected || runId === undefined || isModalOpen()) return
    const a = keyAction(e)
    if (a === null) return
    e.preventDefault()
    switch (a) {
      case 'next': moveRow(1); break
      case 'prev': moveRow(-1); break
      case 'recNext': void moveRecord(1); break
      case 'recPrev': void moveRecord(-1); break
      case 'confirm': void act('confirm'); break
      case 'reject': void act('reject'); break
      case 'undo': void act('undo'); break
      case 'toggleBatch': toggleBatch(); break
      case 'filter': if (pop) closePop(); else openPop(); break
      case 'openGraph': void openInGraph(); break
      case 'escape':
        if (undoPrompt) { undoPrompt = null; paintHead() }
        else if (batch[tab].size) { batch[tab].clear(); render() }
        break
    }
  }
  document.addEventListener('keydown', onKey)

  // ---- helpers ---------------------------------------------------------------
  function showMessage(text: string | null): void {
    message.classList.toggle('hidden', text === null)
    message.textContent = text ?? ''
    body.classList.toggle('hidden', text !== null)
    top.classList.toggle('hidden', text !== null)
    foot.classList.toggle('hidden', text !== null)
  }

  function currentOpen(): OpenItem[] { return openItems(all, index, deps.tags(), deps.dismissed()) }
  function currentReviewed(): ReviewedItem[] { return reviewedItems(deps.tags(), deps.dismissed(), index, all) }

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
    clearEvidence()
  }

  // ---- render ----------------------------------------------------------------
  function render(): void {
    if (runId === undefined) { showMessage('Please load a run first.'); clearEvidence(); return }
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
      shownKeys = []
      batch.open.clear()
      selected.open = null
      syncEvidence(null)
      return
    }
    const keys = shown.map(i => pairKey(i.s.target, i.s.category))
    shownKeys = keys
    pruneBatch('open', keys)
    if (selected.open === null || !keys.includes(selected.open)) selected.open = keys[0]
    for (const item of shown) {
      const key = pairKey(item.s.target, item.s.category)
      const r = el('div', 'sx-row')
      r.dataset.key = key
      if (key === selected.open) r.classList.add('sel')
      if (batch.open.has(key)) r.classList.add('batch')
      const line = el('div', 'sx-line')
      line.append(chip(item.s.category), el('span', 'sx-target', targetLabel(item.s.target)))
      const meta = el('div', 'sx-meta', `${pct(item.s.confidence)} · ${item.s.occurrences}x · ${plural(item.rules.length, 'rule')}`)
      r.append(line, meta)
      r.onclick = () => select('open', key)
      rows.appendChild(r)
    }
    syncEvidence(subjectOf())
  }

  function renderReviewedList(reviewed: ReviewedItem[]): void {
    const shown = applyReviewedFilter(reviewed, filters.reviewed)
    shownCount = { shown: shown.length, total: reviewed.length }
    listCount.textContent = shown.length === reviewed.length ? String(reviewed.length) : `${shown.length} of ${reviewed.length}`
    if (shown.length === 0) {
      rows.appendChild(el('div', 'sx-empty', reviewed.length === 0
        ? 'Nothing reviewed yet. Confirmed and rejected suggestions appear here.'
        : 'No reviewed item matches the current filter.'))
      shownKeys = []
      batch.reviewed.clear()
      selected.reviewed = null
      syncEvidence(null)
      return
    }
    const keys = shown.map(i => pairKey(i.target, i.category))
    shownKeys = keys
    pruneBatch('reviewed', keys)
    if (selected.reviewed === null || !keys.includes(selected.reviewed)) selected.reviewed = keys[0]
    for (const item of shown) {
      const key = pairKey(item.target, item.category)
      const r = el('div', `sx-row ${item.state}`)
      r.dataset.key = key
      if (key === selected.reviewed) r.classList.add('sel')
      if (batch.reviewed.has(key)) r.classList.add('batch')
      const line = el('div', 'sx-line')
      line.append(chip(item.category), el('span', 'sx-target', targetLabel(item.target)))
      const meta = el('div', 'sx-meta')
      meta.append(el('span', `sx-state ${item.state}`, item.state), el('span', 'sx-when', when(item.at)))
      if (!item.matched) meta.append(el('span', 'sx-gone', 'no longer matched'))
      r.append(line, meta)
      r.onclick = () => select('reviewed', key)
      rows.appendChild(r)
    }
    syncEvidence(subjectOf())
  }

  function select(t: Tab, key: string): void {
    if (selected[t] !== key) undoPrompt = null
    selected[t] = key
    for (const r of rows.querySelectorAll<HTMLElement>('.sx-row')) r.classList.toggle('sel', r.dataset.key === key)
    syncEvidence(subjectOf())
  }

  // The selected list item of the current tab, as an evidence subject.
  function subjectOf(): Subject | null {
    const key = selected[tab]
    if (key === null) return null
    if (tab === 'open') {
      const i = currentOpen().find(x => pairKey(x.s.target, x.s.category) === key)
      return i ? { key: `open\u0000${key}`, target: i.s.target, category: i.s.category, rules: i.rules, tids: i.tids, matched: true } : null
    }
    const r = currentReviewed().find(x => pairKey(x.target, x.category) === key)
    return r ? { key: `reviewed\u0000${key}`, target: r.target, category: r.category, rules: r.rules, tids: r.tids, matched: r.matched, state: r.state } : null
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
      evDirty = true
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
    batch.open.clear()
    batch.reviewed.clear()
    undoPrompt = null
    clearEvidence()
    evDirty = true
  }

  // Keys and refreshes only run while the view is on screen; showView calls
  // refresh() right after activating it.
  function setActive(on: boolean): void {
    active = on
    if (!on) closePop()
  }

  return { refresh, reset, setActive }
}
