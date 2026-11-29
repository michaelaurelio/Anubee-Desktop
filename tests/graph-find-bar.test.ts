// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import cytoscape, { type Core, type NodeSingular } from 'cytoscape'
import { wireGraphFind, openGraphFind, closeGraphFind, refreshGraphFind } from '../src/renderer/graph-find'

const MARKUP =
  '<div id="cy"><div id="gfind" class="hidden"><span class="gfind-tag">GRAPH</span>' +
  '<input id="gfind-input" type="text" maxlength="1024" /><span id="gfind-count"></span>' +
  '<button id="gfind-prev"></button><button id="gfind-next"></button><button id="gfind-close"></button></div></div>'

const node = (id: string, full: string, x: number, y: number) =>
  ({ data: { id, label: full, full }, position: { x, y } })
// Positions given to cy.add() stick; those given to the constructor are reset.
const make = (elements: any[]): Core => {
  const cy = cytoscape({ headless: true })
  cy.add(elements)
  return cy
}
const trio = () => [
  node('a', 'open (libc.so)', 0, 0),
  node('b', 'read (libc.so)', 0, 10),
  node('c', 'write (libc.so)', 0, 20),
  node('d', 'scan (libguard.so)', 0, 30),
]

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const hidden = (): boolean => $('gfind').classList.contains('hidden')
const count = (): string => $('gfind-count').textContent ?? ''
const type = (text: string): void => {
  const i = $<HTMLInputElement>('gfind-input')
  i.value = text
  i.dispatchEvent(new Event('input', { bubbles: true }))
}
const key = (k: string, shiftKey = false): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true })
  $('gfind-input').dispatchEvent(e)
  return e
}
const cur = (cy: Core): string[] => cy.nodes('.find-cur').map(n => n.id())

let cy: Core
let focus: Mock<(n: NodeSingular) => void>
let onOpen: Mock<() => void>

function setup(canOpen = () => true, elements: any[] = trio()): void {
  document.body.innerHTML = MARKUP
  cy = make(elements)
  focus = vi.fn<(n: NodeSingular) => void>()
  onOpen = vi.fn<() => void>()
  wireGraphFind(cy, { canOpen, onOpen, focus })
}

describe('graph find bar', () => {
  beforeEach(() => setup())

  it('typing marks matches immediately and focuses the first', () => {
    openGraphFind()
    type('libc')
    expect(count()).toBe('1 of 3')
    expect(cy.nodes('.find-hit').length).toBe(3)
    expect(cur(cy)).toEqual(['a'])
    expect(focus).toHaveBeenCalledTimes(1)
    expect(focus.mock.calls[0][0].id()).toBe('a')
  })

  it('next / Enter and prev / Shift+Enter step with wrap', () => {
    openGraphFind()
    type('libc')
    $('gfind-next').click()
    expect(count()).toBe('2 of 3')
    expect(cur(cy)).toEqual(['b'])
    key('Enter', true)
    expect(count()).toBe('1 of 3')
    $('gfind-prev').click()
    expect(count()).toBe('3 of 3')
    key('Enter')
    expect(count()).toBe('1 of 3')
    expect(focus.mock.calls.at(-1)![0].id()).toBe('a')
  })

  it('shows "no matches" for a miss and nothing for a blank query', () => {
    openGraphFind()
    type('zzz')
    expect(count()).toBe('no matches')
    expect(cy.nodes('.find-hit').length).toBe(0)
    $('gfind-next').click()
    expect(count()).toBe('no matches')
    type('   ')
    expect(count()).toBe('')
  })

  it('Esc and x close the bar and clear the rings, keeping the query', () => {
    openGraphFind()
    type('libc')
    const esc = key('Escape')
    expect(esc.defaultPrevented).toBe(true)
    expect(hidden()).toBe(true)
    expect(cy.nodes('.find-hit').length).toBe(0)
    openGraphFind()
    expect($<HTMLInputElement>('gfind-input').value).toBe('libc')
    expect(cy.nodes('.find-hit').length).toBe(3)
    expect(count()).toBe('1 of 3')
    $('gfind-close').click()
    expect(hidden()).toBe(true)
    expect(cy.nodes('.find-hit').length).toBe(0)
  })

  it('Esc does not propagate', () => {
    openGraphFind()
    const outer = vi.fn()
    document.addEventListener('keydown', outer)
    key('Escape')
    document.removeEventListener('keydown', outer)
    expect(outer).not.toHaveBeenCalled()
  })

  it('refreshGraphFind re-matches a redrawn graph from the first hit', () => {
    openGraphFind()
    type('libc')
    $('gfind-next').click()
    focus.mockClear()
    cy.elements().remove()
    cy.add([node('x', 'dup (libc.so)', 0, 0), node('y', 'dup2 (libc.so)', 0, 5)])
    refreshGraphFind()
    expect(count()).toBe('1 of 2')
    expect(cur(cy)).toEqual(['x'])
    expect(focus).not.toHaveBeenCalled()
  })

  it('refreshGraphFind does nothing while closed', () => {
    refreshGraphFind()
    expect(cy.nodes('.find-hit').length).toBe(0)
  })

  it('does not open when canOpen is false', () => {
    setup(() => false)
    openGraphFind()
    expect(hidden()).toBe(true)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('calls onOpen when it opens', () => {
    openGraphFind()
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(hidden()).toBe(false)
  })

  it('opening when already open focuses and selects without resetting', () => {
    openGraphFind()
    type('libc')
    $('gfind-next').click()
    const input = $<HTMLInputElement>('gfind-input')
    const sel = vi.spyOn(input, 'select')
    openGraphFind()
    expect(document.activeElement).toBe(input)
    expect(sel).toHaveBeenCalled()
    expect(count()).toBe('2 of 3')
  })

  it('closeGraphFind is safe when already closed', () => {
    closeGraphFind()
    expect(hidden()).toBe(true)
  })

  it('wiring twice yields one step per Enter', () => {
    wireGraphFind(cy, { canOpen: () => true, onOpen, focus })
    openGraphFind()
    type('libc')
    key('Enter')
    expect(count()).toBe('2 of 3')
  })

  it('writes the count as text, never markup', () => {
    openGraphFind()
    type('<img src=x onerror=1>')
    expect($('gfind-count').children.length).toBe(0)
  })
})
