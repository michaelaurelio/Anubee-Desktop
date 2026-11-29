// Ctrl+F search popup: a centred modal that searches the table's applied filter
// and jumps to a picked record. State (text, case, scope, highlighted id) outlives
// the modal so reopening picks up where the user left off.
import type { Search, SearchScope } from '@shared/filter'
import { MAX_SEARCH_LEN } from '@shared/filter'
import type { SearchPage, SearchRow } from '@shared/search'
import type { SearchView } from '@shared/view-snapshot'
import { showModal, closeModal, isModalOpen } from './modal'
import { makeEpoch } from './selection-epoch'
import { trimAround, writeHighlighted } from './search-snippet'

export const SEARCH_DEBOUNCE_MS = 250
export const RESULT_PAGE = 100
const NEAR_BOTTOM_PX = 40

export interface SearchPopupHooks {
  run: (s: Search, page: { limit: number; offset: number }) => Promise<SearchPage> // caller binds tableFilter + run
  jump: (id: number) => Promise<boolean | null>                                   // false => miss, null => dropped
  context: () => { filterText: string; total: number; engine: 'syscall' | 'func' }
}
export type SearchPopupState = SearchView

const SCOPES: SearchScope[] = ['all', 'syscall', 'args', 'stack']
const fmt = (n: number): string => n.toLocaleString('en-US')

let hooks: SearchPopupHooks | undefined
let text = ''
let caseSensitive = false
let scope: SearchScope = 'all'
let activeId: number | null = null
let open = false

// Per-open view state.
let rows: SearchRow[] = []
let total = 0
let stale = false
let loading = false
let busy = false // a fresh search (page 0) is in flight
let jumpSeq = 0
let timer: ReturnType<typeof setTimeout> | undefined
let miss = false
const epoch = makeEpoch()
let els: { input: HTMLInputElement; aa: HTMLButtonElement; scopes: HTMLButtonElement[]; count: HTMLElement; list: HTMLElement; pos: HTMLElement } | undefined

export function wireSearchPopup(h: SearchPopupHooks): void { hooks = h }
export function isSearchPopupOpen(): boolean { return open }
// Closes the popup if it is the open modal; any other modal is left alone.
export function closeSearchPopup(): void { if (open) closeModal() }
export function searchPopupState(): SearchPopupState { return { text, caseSensitive, scope, open, activeId } }

const trimmed = (): string => text.trim().slice(0, MAX_SEARCH_LEN)
const activeIdx = (): number => (activeId === null ? -1 : rows.findIndex(r => r.id === activeId))
const subtitle = (): string => {
  const c = hooks!.context()
  return `${c.filterText ? `in filter ${c.filterText}` : 'no filter'} · ${fmt(c.total)} rows`
}

function paintMeta(): void {
  if (!els) return
  const c = hooks!.context()
  els.scopes.forEach((b, i) => {
    b.textContent = i === 1 && c.engine === 'func' ? 'fn' : SCOPES[i]
    b.classList.toggle('on', SCOPES[i] === scope)
  })
  els.aa.setAttribute('aria-pressed', String(caseSensitive))
  els.count.textContent = miss ? 'not in the current table'
    : !trimmed() || stale && !rows.length ? ''
    : total === 0 ? 'no matches' : total === 1 ? '1 match' : `${fmt(total)} matches`
  const i = activeIdx()
  els.pos.textContent = i < 0 ? '' : `${fmt(i + 1)} / ${fmt(total)}`
}

function paintActive(scrollTo: boolean): void {
  if (!els) return
  for (const r of Array.from(els.list.children) as HTMLElement[]) {
    const on = activeId !== null && r.dataset.id === String(activeId)
    r.classList.toggle('on', on)
    if (on && scrollTo) r.scrollIntoView?.({ block: 'nearest' })
  }
  paintMeta()
}

function addRows(from: number): void {
  if (!els) return
  const needle = trimmed()
  for (const r of rows.slice(from)) {
    const row = document.createElement('div')
    row.className = 'sp-row'; row.dataset.id = String(r.id)
    const cell = (cls: string, t: string): HTMLElement => {
      const s = document.createElement('span'); s.className = cls; s.textContent = t; return s
    }
    const snip = document.createElement('span'); snip.className = 'sp-snip'
    writeHighlighted(snip, trimAround(r.snippet, needle, caseSensitive), needle, caseSensitive)
    row.append(cell('sp-id', String(r.id)), cell('sp-tid', String(r.tid)), cell('sp-label', r.label), snip,
      cell(`sp-where w-${r.where}`, r.where === 'args' ? 'arg' : r.where))
    els.list.append(row)
  }
}

function paintAll(): void {
  if (!els) return
  els.list.textContent = ''
  addRows(0)
  paintActive(true)
}

function runNow(): void {
  if (!open || !hooks) return
  clearTimeout(timer); timer = undefined
  const tok = epoch.bump()
  loading = false; miss = false; busy = true
  const needle = trimmed()
  if (!needle) {
    rows = []; total = 0; stale = false; activeId = null; busy = false
    paintAll(); return
  }
  hooks.run({ text: needle, caseSensitive, scope }, { limit: RESULT_PAGE, offset: 0 }).then(page => {
    if (!epoch.isCurrent(tok)) return
    rows = page.rows; total = page.total; stale = false; busy = false
    if (activeIdx() < 0) activeId = rows.length ? rows[0].id : null
    paintAll()
  }, () => {
    if (!epoch.isCurrent(tok)) return
    rows = []; total = 0; stale = false; activeId = null; busy = false
    paintAll()
  })
}

function schedule(): void {
  stale = true; miss = false
  clearTimeout(timer)
  timer = setTimeout(runNow, SEARCH_DEBOUNCE_MS)
}

function loadMore(): void {
  if (!open || !hooks || loading || busy || stale || rows.length === 0 || rows.length >= total) return
  const tok = epoch.bump()
  loading = true
  const from = rows.length
  hooks.run({ text: trimmed(), caseSensitive, scope }, { limit: RESULT_PAGE, offset: from }).then(page => {
    if (!epoch.isCurrent(tok)) return
    loading = false
    rows = rows.concat(page.rows); total = page.total
    addRows(from); paintMeta()
  }, () => { if (epoch.isCurrent(tok)) loading = false })
}

function move(d: number): void {
  if (!rows.length) return
  const i = Math.min(rows.length - 1, Math.max(0, activeIdx() + d))
  activeId = rows[i].id
  paintActive(true)
}

function pick(id: number): void {
  activeId = id
  miss = false
  paintActive(false)
  const tok = ++jumpSeq
  hooks!.jump(id).then(ok => {
    if (!open || tok !== jumpSeq || ok === null) return
    miss = !ok
    paintMeta()
  }, () => { /* a failed jump leaves the popup as is */ })
}

function build(host: HTMLElement): void {
  const input = document.createElement('input')
  input.type = 'text'; input.maxLength = MAX_SEARCH_LEN; input.spellcheck = false
  input.setAttribute('aria-label', 'search records'); input.value = text
  input.addEventListener('input', () => { text = input.value; schedule() })
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (stale || busy) runNow()
      else if (activeId !== null) pick(activeId)
    }
  })
  const aa = document.createElement('button')
  aa.className = 'sp-case'; aa.textContent = 'Aa'; aa.title = 'Match case'
  aa.onclick = () => { caseSensitive = !caseSensitive; paintMeta(); runNow(); input.focus() }
  const inRow = document.createElement('div'); inRow.className = 'sp-input'
  inRow.append(input, aa)

  const sw = document.createElement('div'); sw.className = 'sp-scope'
  const scopes = SCOPES.map(s => {
    const b = document.createElement('button')
    b.onclick = () => { scope = s; paintMeta(); runNow(); input.focus() }
    return b
  })
  sw.append(...scopes)
  const count = document.createElement('span'); count.className = 'sp-count'
  const meta = document.createElement('div'); meta.className = 'sp-meta'
  meta.append(sw, count)

  const list = document.createElement('div'); list.className = 'sp-list'
  list.addEventListener('mousedown', e => e.preventDefault()) // keep the input focused
  list.addEventListener('click', e => {
    const row = (e.target as Element).closest<HTMLElement>('.sp-row')
    if (row) { pick(Number(row.dataset.id)); input.focus() }
  })
  list.addEventListener('scroll', () => {
    if (list.scrollHeight - list.scrollTop - list.clientHeight <= NEAR_BOTTOM_PX) loadMore()
  })

  const hint = document.createElement('span'); hint.textContent = '↑ ↓ move · Enter / click jump · Esc close'
  const pos = document.createElement('span'); pos.className = 'sp-pos'
  const foot = document.createElement('div'); foot.className = 'sp-foot'
  foot.append(hint, pos)

  host.append(inRow, meta, list, foot)
  els = { input, aa, scopes, count, list, pos }
  paintMeta()
}

export function openSearchPopup(): void {
  if (!hooks) return
  if (open && els) { els.input.focus(); els.input.select(); return }
  open = true; rows = []; total = 0; stale = false; loading = false; busy = false; miss = false
  showModal({
    title: 'Search records', subtitle: subtitle(), width: 520, closeOnBackdrop: false, className: 'search-popup',
    render: build,
    onClose: () => {
      open = false; clearTimeout(timer); timer = undefined; epoch.bump(); jumpSeq++; els = undefined
    },
  })
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('class', 'ic sp-ic'); icon.setAttribute('viewBox', '0 0 24 24')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', '#i-search')
  icon.append(use)
  document.querySelector('.search-popup .modal-head')?.prepend(icon)
  els!.input.focus()
  runNow()
}

export function refreshSearchPopup(o?: { runChanged?: boolean }): void {
  if (o?.runChanged) activeId = null // a new run drops the highlight even while closed
  if (!open || !isModalOpen()) return
  const sub = document.querySelector('.search-popup .modal-sub')
  if (sub) sub.textContent = subtitle()
  runNow()
}
