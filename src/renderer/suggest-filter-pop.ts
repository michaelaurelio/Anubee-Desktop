// The Filter & sort popup behind the Suggestions list's funnel button. It edits
// one SuggestFilter live: every control writes through `set` at once, and the
// list behind it re-renders. Pure DOM, no IPC.
import type { RaspCategory } from '@shared/project-store'
import type { ReviewState, SuggestFilter } from './suggest-model'
import { DEFAULT_FILTER } from './suggest-model'

const CATEGORIES: RaspCategory[] = ['root', 'debugger', 'emulator', 'integrity', 'hook', 'custom']
const STATES: ReviewState[] = ['confirmed', 'rejected']

export interface FilterPopOpts {
  tab: 'open' | 'reviewed'
  filter(): SuggestFilter
  set(f: SuggestFilter): void
  rules: { ruleId: string; suggestions: number }[]   // rules that fired on this run
  count(): { shown: number; total: number }
}

export interface FilterPop { el: HTMLElement; sync(): void }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

// A null list means "all"; selecting every member collapses back to null so the
// filter reads as default again.
function toggleIn<T>(cur: T[] | null, every: T[], v: T): T[] | null {
  const set = new Set(cur ?? every)
  if (set.has(v)) set.delete(v)
  else set.add(v)
  const out = every.filter(x => set.has(x))
  return out.length === every.length ? null : out
}

export function buildFilterPop(o: FilterPopOpts): FilterPop {
  const root = el('div', 'sx-pop')
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', 'Filter and sort')
  const ruleIds = o.rules.map(r => r.ruleId)
  let ruleQuery = ''
  const set = (patch: Partial<SuggestFilter>): void => o.set({ ...o.filter(), ...patch })

  const head = el('div', 'sx-pop-head')
  const count = el('span', 'sx-pop-count')
  head.append(el('span', 'sx-pop-title', 'Filter & sort'), el('span', 'sx-grow'), count)

  const section = (label: string): HTMLElement => {
    const s = el('div', 'sx-pop-sec')
    s.appendChild(el('div', 'sx-pop-label', label))
    return s
  }

  // Category toggles.
  const cats = section('Category')
  const catBtns = CATEGORIES.map(c => {
    const b = el('button', 'sx-tog')
    b.type = 'button'
    b.dataset.cat = c
    b.append(el('span', `cat-dot cat-${c}`), document.createTextNode(c))
    b.onclick = () => set({ categories: toggleIn(o.filter().categories, CATEGORIES, c) })
    cats.appendChild(b)
    return b
  })

  // Rules: search, tri-state "All rules", one checkbox per fired rule.
  const rulesSec = section('Rules')
  const search = el('input', 'sx-rule-search')
  search.type = 'text'
  search.placeholder = 'search rules'
  search.spellcheck = false
  const allLabel = el('label', 'sx-cb sx-rule-all-row')
  const all = el('input', 'sx-rule-all')
  all.type = 'checkbox'
  allLabel.append(all, el('span', undefined, 'All rules'))
  all.onchange = () => {
    const f = o.filter()
    set({ rules: f.rules === null ? [] : null })
  }
  const opts = el('div', 'sx-rule-opts')
  rulesSec.append(search, allLabel, opts)
  const paintRuleOpts = (): void => {
    opts.innerHTML = ''
    const q = ruleQuery.trim().toLowerCase()
    const sel = o.filter().rules
    for (const r of o.rules) {
      if (q && !r.ruleId.toLowerCase().includes(q)) continue
      const row = el('label', 'sx-cb sx-rule-opt')
      row.dataset.rule = r.ruleId
      const cb = el('input')
      cb.type = 'checkbox'
      cb.checked = sel === null || sel.includes(r.ruleId)
      cb.onchange = () => set({ rules: toggleIn(o.filter().rules, ruleIds, r.ruleId) })
      row.append(cb, el('span', 'sx-rule-id', r.ruleId), el('span', 'sx-rule-n', String(r.suggestions)))
      opts.appendChild(row)
    }
    if (opts.childElementCount === 0) opts.appendChild(el('div', 'sx-pop-none', 'No rule matches'))
  }
  search.oninput = () => { ruleQuery = search.value; paintRuleOpts() }

  // Minimum confidence.
  const confSec = section('Min confidence')
  const confRow = el('div', 'sx-conf-row')
  const range = el('input', 'sx-minconf')
  range.type = 'range'
  range.min = '0'
  range.max = '100'
  range.step = '5'
  const confVal = el('span', 'sx-conf-val')
  range.oninput = () => set({ minConfidence: Number(range.value) })
  confRow.append(range, confVal)
  confSec.appendChild(confRow)

  // Sort.
  const sortSec = section('Sort by')
  const sorts: [SuggestFilter['sort'], string][] = [
    ['default', o.tab === 'open' ? 'Default (first seen in run)' : 'Default (newest first)'],
    ['confidence', 'Confidence'], ['occurrences', 'Occurrences'], ['target', 'Target name'],
  ]
  const radios = sorts.map(([v, label]) => {
    const row = el('label', 'sx-cb')
    const r = el('input')
    r.type = 'radio'
    r.name = 'sx-sort'
    r.value = v
    r.onchange = () => { if (r.checked) set({ sort: v }) }
    row.append(r, el('span', undefined, label))
    sortSec.appendChild(row)
    return r
  })
  const dir = el('button', 'sx-dir')
  dir.type = 'button'
  dir.onclick = () => set({ dir: o.filter().dir === 'desc' ? 'asc' : 'desc' })
  sortSec.appendChild(dir)

  // State (Reviewed only).
  let stateBtns: HTMLButtonElement[] = []
  const stateSec = o.tab === 'reviewed' ? section('State') : null
  if (stateSec) {
    stateBtns = STATES.map(st => {
      const b = el('button', 'sx-tog')
      b.type = 'button'
      b.dataset.state = st
      b.textContent = st
      b.onclick = () => set({ states: toggleIn(o.filter().states, STATES, st) })
      stateSec.appendChild(b)
      return b
    })
  }

  const foot = el('div', 'sx-pop-foot')
  const reset = el('button', 'btn sx-reset', 'Reset')
  reset.type = 'button'
  reset.onclick = () => o.set({ ...DEFAULT_FILTER })
  foot.append(el('span', 'sx-grow'), reset)

  root.append(head, cats, rulesSec, confSec, sortSec)
  if (stateSec) root.appendChild(stateSec)
  root.appendChild(foot)

  // Bring every control in line with the current filter (after a change from
  // any control, or a Reset) without rebuilding the inputs being used.
  function sync(): void {
    const f = o.filter()
    const c = o.count()
    count.textContent = `${c.shown} of ${c.total} shown`
    for (const b of catBtns) b.classList.toggle('on', f.categories === null || f.categories.includes(b.dataset.cat as RaspCategory))
    all.checked = f.rules === null
    all.indeterminate = f.rules !== null && f.rules.length > 0
    paintRuleOpts()
    if (document.activeElement !== range) range.value = String(f.minConfidence)
    confVal.textContent = `${f.minConfidence}%`
    for (const r of radios) r.checked = r.value === f.sort
    dir.textContent = f.sort === 'default'
      ? (f.dir === 'desc' ? '↓ as listed' : '↑ reversed')
      : (f.dir === 'desc' ? '↓ descending' : '↑ ascending')
    for (const b of stateBtns) b.classList.toggle('on', f.states === null || f.states.includes(b.dataset.state as ReviewState))
  }
  sync()
  return { el: root, sync }
}
