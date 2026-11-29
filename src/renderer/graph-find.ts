// Graph find (Ctrl+Shift+F): rings nodes of the already-drawn graph whose name
// matches a string. Renderer-only; never queries the database and never touches
// the record-path `highlighted` / `dimmed` classes (see graph-highlight.ts).
import type { Core } from 'cytoscape'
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
