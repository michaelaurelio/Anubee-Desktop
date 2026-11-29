import { describe, it, expect } from 'vitest'
import cytoscape from 'cytoscape'
import { findNodes, markFind, clearFind, stepIndex } from '../src/renderer/graph-find'
import { applyHighlight } from '../src/renderer/graph-highlight'

const node = (id: string, full: string, x = 0, y = 0, label = full) =>
  ({ data: { id, label, full }, position: { x, y } })
// Elements are added after init: positions given in the init options are reset
// to 0,0 by cytoscape's default layout pass, positions given to cy.add() stick.
const make = (elements: any[]) => {
  const cy = cytoscape({ headless: true })
  cy.add(elements)
  return cy
}

describe('findNodes', () => {
  it('matches the full label, not the truncated one', () => {
    const cy = make([node('n1', 'very_long_symbol_name_scan_maps (libguard.so)', 0, 0, '● very_long_symbol_na…')])
    expect(findNodes(cy, 'scan_maps')).toEqual(['n1'])
  })
  it('matches the id after its kind prefix', () => {
    const cy = make([node('nat:libc.so!fopen', 'fopen (libc.so)')])
    expect(findNodes(cy, 'libc.so!fopen')).toEqual(['nat:libc.so!fopen'])
  })
  it('does not match the kind prefix itself', () => {
    const cy = make([node('nat:libc.so!fopen', 'fopen (libc.so)')])
    expect(findNodes(cy, 'nat:')).toEqual([])
  })
  it('is case-insensitive; blank query finds nothing', () => {
    const cy = make([node('nat:libc.so!fopen', 'fopen (libc.so)')])
    expect(findNodes(cy, 'LIBC')).toHaveLength(1)
    expect(findNodes(cy, '')).toEqual([])
    expect(findNodes(cy, '  ')).toEqual([])
  })
  it('treats regex metacharacters literally', () => {
    const cy = make([node('a', 'abc'), node('b', 'a.c')])
    expect(findNodes(cy, 'a.c')).toEqual(['b'])
  })
  it('orders by y then x', () => {
    const cy = make([node('a', 'hit', 200, 50), node('b', 'hit', 100, 50), node('c', 'hit', 0, 10)])
    expect(findNodes(cy, 'hit')).toEqual(['c', 'b', 'a'])
  })
})

describe('markFind / clearFind', () => {
  const graph = () => make([
    node('A', 'a'), node('B', 'b'), node('C', 'c'),
    { data: { id: 'A=>B', source: 'A', target: 'B' } },
  ])
  const classes = (cy: any) => cy.elements().map((e: any) => `${e.id()}:${e.classes().filter((c: string) => c === 'highlighted' || c === 'dimmed').join(',')}`)

  it('markFind sets hit/cur and leaves record highlight classes alone', () => {
    const cy = graph()
    applyHighlight(cy, { nodes: ['A'], edges: [] })
    const before = classes(cy)
    markFind(cy, ['A', 'B'], 1)
    expect(cy.$id('A').hasClass('find-hit')).toBe(true)
    expect(cy.$id('B').hasClass('find-hit')).toBe(true)
    expect(cy.$id('A').hasClass('find-cur')).toBe(false)
    expect(cy.$id('B').hasClass('find-cur')).toBe(true)
    markFind(cy, ['C'], 0)
    expect(cy.$id('A').hasClass('find-hit')).toBe(false)
    expect(cy.$id('B').hasClass('find-hit') || cy.$id('B').hasClass('find-cur')).toBe(false)
    expect(cy.$id('C').hasClass('find-cur')).toBe(true)
    expect(classes(cy)).toEqual(before)
  })
  it('clearFind removes only find classes', () => {
    const cy = graph()
    applyHighlight(cy, { nodes: ['A'], edges: [] })
    const before = classes(cy)
    markFind(cy, ['A', 'B'], 0)
    clearFind(cy)
    expect(cy.elements('.find-hit, .find-cur')).toHaveLength(0)
    expect(classes(cy)).toEqual(before)
  })
  it('ignores ids that are not in the graph', () => {
    const cy = graph()
    markFind(cy, ['nope', 'A'], 0)
    expect(cy.$id('A').hasClass('find-hit')).toBe(true)
    expect(cy.elements('.find-cur')).toHaveLength(0)
  })
})

describe('stepIndex', () => {
  it('wraps both ways', () => {
    expect(stepIndex(2, 3, 1)).toBe(0)
    expect(stepIndex(0, 3, -1)).toBe(2)
    expect(stepIndex(1, 3, 1)).toBe(2)
    expect(stepIndex(0, 0, 1)).toBe(-1)
  })
})
