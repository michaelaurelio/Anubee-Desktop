// Graph find (Ctrl+Shift+F): rings nodes of the already-drawn graph whose name
// matches a string. Renderer-only; never queries the database and never touches
// the record-path `highlighted` / `dimmed` classes (see graph-highlight.ts).
import type { Core, NodeSingular } from 'cytoscape'
import { MAX_SEARCH_LEN } from '@shared/filter'

// Node ids in reading order (y ascending, then x) whose full label, or id after
// its kind prefix, contains the query. Plain case-insensitive substring; the
// query is never compiled into a RegExp. Blank query matches nothing.
export function findNodes(cy: Core, query: string): string[] {
  const q = query.trim().slice(0, MAX_SEARCH_LEN).toLowerCase()
  if (!q) return []
  return cy.nodes().toArray()
    .filter(n => {
      const id = n.id()
      const name = String(n.data('full') ?? n.data('label') ?? '').toLowerCase()
      return name.includes(q) || id.slice(id.indexOf(':') + 1).toLowerCase().includes(q)
    })
    .map(n => ({ id: n.id(), x: n.position('x'), y: n.position('y') }))
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(n => n.id)
}

// Ring every id (`find-hit`) and the current one (`find-cur`), clearing the
// previous find classes first.
export function markFind(cy: Core, ids: string[], cur: number): void {
  clearFind(cy)
  ids.forEach(id => cy.getElementById(id).addClass('find-hit'))
  if (cur >= 0 && cur < ids.length) cy.getElementById(ids[cur]).addClass('find-cur')
}

export function clearFind(cy: Core): void {
  cy.elements().removeClass('find-hit find-cur')
}

// Next/previous match index, wrapping; -1 when there are no matches.
export function stepIndex(i: number, n: number, dir: 1 | -1): number {
  if (n <= 0) return -1
  return (i + dir + n) % n
}

export interface GraphFindHooks {
  canOpen: () => boolean
  onOpen: () => void
  focus?: (node: NodeSingular) => void
}

let cyRef: Core | null = null
let hooks: GraphFindHooks | null = null
let ids: string[] = []
let cur = -1
let open = false
let wiring: AbortController | null = null

const el = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null

function defaultFocus(cy: Core, node: NodeSingular): void {
  cy.stop() // drop a pan to a stale match so fast typing lands on the latest one
  cy.animate({ center: { eles: node }, zoom: Math.max(cy.zoom(), 1) }, { duration: 200, queue: false })
}

function focusCurrent(): void {
  if (!cyRef || cur < 0) return
  const node = cyRef.getElementById(ids[cur])
  if (node.empty()) return
  if (hooks?.focus) hooks.focus(node)
  else defaultFocus(cyRef, node)
}

function renderCount(): void {
  const count = el('gfind-count')
  if (!count) return
  const blank = !(el<HTMLInputElement>('gfind-input')?.value ?? '').trim()
  count.textContent = blank ? '' : ids.length === 0 ? 'no matches' : `${cur + 1} of ${ids.length}`
}

// Re-match the typed query on the current graph and ring it from the first hit.
function rematch(): void {
  if (!cyRef) return
  ids = findNodes(cyRef, el<HTMLInputElement>('gfind-input')?.value ?? '')
  cur = stepIndex(-1, ids.length, 1)
  markFind(cyRef, ids, cur)
  renderCount()
}

function step(dir: 1 | -1): void {
  if (!cyRef || ids.length === 0) return
  cur = stepIndex(cur, ids.length, dir)
  markFind(cyRef, ids, cur)
  renderCount()
  focusCurrent()
}

export function openGraphFind(): void {
  if (!hooks || !cyRef) return
  const input = el<HTMLInputElement>('gfind-input')
  if (!input) return
  if (!open) {
    if (!hooks.canOpen()) return
    hooks.onOpen()
    open = true
    el('gfind')?.classList.remove('hidden')
    rematch()
  }
  input.focus()
  input.select()
}

// Hides the bar and removes the rings; the query stays for the next open.
export function closeGraphFind(): void {
  open = false
  el('gfind')?.classList.add('hidden')
  ids = []
  cur = -1
  if (cyRef) clearFind(cyRef)
}

export function refreshGraphFind(): void {
  if (open) rematch()
}

export function wireGraphFind(cy: Core, h: GraphFindHooks): void {
  wiring?.abort()
  wiring = new AbortController()
  const { signal } = wiring
  cyRef = cy
  hooks = h
  ids = []
  cur = -1
  open = false
  const input = el<HTMLInputElement>('gfind-input')
  input?.addEventListener('input', () => {
    rematch()
    focusCurrent()
  }, { signal })
  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      step(e.shiftKey ? -1 : 1)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeGraphFind()
    }
  }, { signal })
  el('gfind-prev')?.addEventListener('click', () => step(-1), { signal })
  el('gfind-next')?.addEventListener('click', () => step(1), { signal })
  el('gfind-close')?.addEventListener('click', closeGraphFind, { signal })
}
