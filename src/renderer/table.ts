import type { TableRow } from '@shared/table'
import { MAX_SEARCH_LEN, type Search } from '@shared/filter'
import { ALL_COLUMNS, type ColumnKey } from './columns'
import { javaLeaf, nativeLeaf, formatDuration } from './call-site'

const LABEL = Object.fromEntries(ALL_COLUMNS.map(c => [c.key, c.label])) as Record<ColumnKey, string>

function span(cls: string, text: string, title = text): HTMLElement {
  const s = document.createElement('span')
  s.className = cls
  s.textContent = text        // trace-derived text is never innerHTML
  s.title = title
  return s
}

// Build the merged call-site cell for one row. Syscall: java leaf over native
// leaf (arrow only when paired); native-only -> single native line; neither ->
// "- no backtrace". Funcs: function over "◂ from" caller.
function renderCallSite(td: HTMLElement, r: TableRow): void {
  td.classList.add('cs')
  if (r.engine === 'func') {
    td.appendChild(span('cs-fn', nativeLeaf(r.fn ?? ''), r.fn ?? ''))
    if (r.caller) td.appendChild(span('cs-caller', nativeLeaf(r.caller), r.caller))
    else td.appendChild(span('cs-caller cs-top', '- top frame'))
    return
  }
  if (r.topJava && r.topNative) {
    td.classList.add('paired')
    td.appendChild(span('cs-java', javaLeaf(r.topJava), r.topJava))
    td.appendChild(span('cs-native', nativeLeaf(r.topNative), r.topNative))
  } else if (r.topNative) {
    td.appendChild(span('cs-native', nativeLeaf(r.topNative), r.topNative))
  } else {
    td.appendChild(span('cs-none', '- no backtrace'))
  }
}

function renderTags(td: HTMLElement, badge: string): void {
  if (!badge) return
  for (const t of badge.replace(/[[\]]/g, '').split(',').map(s => s.trim()).filter(Boolean)) {
    const chip = span(`cat-chip cat-${t}`, t.toUpperCase())
    td.appendChild(chip)
  }
}

function renderElapsed(td: HTMLElement, r: TableRow, max: number): void {
  if (r.elapsed === null || r.elapsed === undefined) { td.textContent = '—'; return }
  td.appendChild(span('dur', formatDuration(r.elapsed)))
  const bar = document.createElement('div')
  bar.className = 'bar' + (max > 0 && r.elapsed >= max ? ' hot' : '')
  bar.style.width = max > 0 ? `${Math.round((r.elapsed / max) * 100)}%` : '0%'
  td.appendChild(bar)
}

function renderRetval(td: HTMLElement, r: TableRow): void {
  if (r.retval === null || r.retval === undefined) { td.textContent = '—'; return }
  const neg = r.retval < 0
  td.appendChild(span(neg ? 'neg' : '', String(r.retval)))
}

// Simple text columns: value + title, empty -> ''.
const TEXT: Partial<Record<ColumnKey, (r: TableRow) => string>> = {
  id: r => String(r.id),
  tid: r => String(r.tid),
  syscall: r => r.syscall,
  java: r => (r.hasJava ? '✓' : ''),
  topJava: r => r.topJava ?? '',
  topNative: r => r.topNative ?? '',
  fn: r => r.fn ?? '',
  caller: r => r.caller ?? '',
  arg: r => r.arg,
}

// Normalise like the SQL side: trim, cap the length; blank means no search.
function normalizeQuery(query: string): string {
  return typeof query === 'string' ? query.trim().slice(0, MAX_SEARCH_LEN) : ''
}

// Compile the literal-match RegExp once; null for a blank query. Metacharacters
// are escaped, so the user text can never act as a pattern.
function compileQuery(query: string, caseSensitive: boolean): RegExp | null {
  const q = normalizeQuery(query)
  if (!q) return null
  return new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive === true ? 'g' : 'gi')
}

// Columns whose content the SQL search checks (see matchParts in shared/filter).
const SEARCHED: ReadonlySet<ColumnKey> = new Set<ColumnKey>(
  ['syscall', 'callSite', 'topJava', 'topNative', 'fn', 'caller', 'arg'])

export function markMatches(el: HTMLElement, query: string, caseSensitive: boolean): number {
  const re = compileQuery(query, caseSensitive)
  return re ? markWith(el, re) : 0
}

// Wrap every match inside `el`'s text nodes in a <mark>. Text nodes only (never
// innerHTML); offsets come from the original string, so length-changing
// lowercasing cannot skew them.
function markWith(el: HTMLElement, re: RegExp): number {
  const texts: Text[] = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text)
  let count = 0
  for (const node of texts) {
    const text = node.data
    const frag = document.createDocumentFragment()
    let last = 0
    let found = false
    re.lastIndex = 0
    for (let m = re.exec(text); m; m = re.exec(text)) {
      found = true
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)))
      const mark = document.createElement('mark')
      mark.textContent = m[0]
      frag.appendChild(mark)
      last = m.index + m[0].length
      count++
    }
    if (!found) continue
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)))
    node.replaceWith(frag)
  }
  return count
}

// Render the master table. Cells that carry structure (callSite, tags, elapsed,
// retval) build child elements; the rest set textContent. `elapsedMax` scales
// the funcs duration bar (pass the visible page's max elapsed, or 0 to hide bars).
export function renderTable(
  rows: TableRow[],
  columns: ColumnKey[],
  onSelect: (row: TableRow) => void,
  badgeFor: (row: TableRow) => string = () => '',
  elapsedMax = 0,
  search?: Search,
): void {
  const re = search ? compileQuery(search.text, search.caseSensitive === true) : null
  const host = document.querySelector<HTMLElement>('#table .table-scroll')
  if (!host) return
  host.innerHTML = ''

  const tbl = document.createElement('table')
  const head = tbl.insertRow()
  for (const key of columns) {
    const th = document.createElement('th')
    th.className = `col-${key}`
    th.textContent = LABEL[key]
    th.title = LABEL[key]
    head.appendChild(th)
    const grip = document.createElement('span')
    grip.className = 'col-grip'
    grip.dataset.col = key
    th.appendChild(grip)
  }

  for (const r of rows) {
    const tr = tbl.insertRow()
    tr.dataset.rowId = String(r.id)
    const badge = badgeFor(r)
    for (const key of columns) {
      const td = tr.insertCell()
      td.className = `col-${key}`
      if (key === 'callSite') renderCallSite(td, r)
      else if (key === 'tags') renderTags(td, badge)
      else if (key === 'elapsed') renderElapsed(td, r, elapsedMax)
      else if (key === 'retval') renderRetval(td, r)
      else {
        const c = TEXT[key]?.(r) ?? ''
        td.textContent = c
        if (c) td.title = c
      }
    }
    if (re) {
      let total = 0
      columns.forEach((key, i) => { if (SEARCHED.has(key)) total += markWith(tr.cells[i], re) })
      if (total === 0 && r.searchHit && (r.searchHit.stack || r.searchHit.args)) {
        const cell = tr.querySelector<HTMLElement>('td.col-callSite') ?? tr.cells[tr.cells.length - 1]
        cell?.appendChild(span('search-pill', r.searchHit.stack ? 'in backtrace' : 'in args'))
      }
    }
    tr.style.cursor = 'pointer'
    tr.onclick = () => onSelect(r)
  }

  host.appendChild(tbl)
}
