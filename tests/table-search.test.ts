// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import type { Search } from '@shared/filter'
import {
  wireTableSearch, openTableSearch, activeSearch, resetTableSearch, setTableSearchCount,
} from '../src/renderer/table-search'

const MARKUP =
  '<div id="table"><div class="panel-head"><button id="cols-btn"></button></div>' +
  '<div id="tsearch" class="hidden"><input id="tsearch-input" type="text" maxlength="1024" />' +
  '<span id="tsearch-count"></span><button id="tsearch-case" aria-pressed="false"></button>' +
  '<button id="tsearch-close"></button></div></div>'

let apply: Mock<(s: Search | undefined) => void>
let onOpen: Mock<() => void>

function setup(canOpen = () => true): void {
  document.body.innerHTML = MARKUP
  apply = vi.fn<(s: Search | undefined) => void>()
  onOpen = vi.fn<() => void>()
  wireTableSearch({ apply, canOpen, onOpen })
}
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const hidden = (id: string): boolean => $(id).classList.contains('hidden')

function type(el: HTMLInputElement, text: string): void {
  el.value = text
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
function key(el: HTMLElement, k: string): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
  el.dispatchEvent(e)
  return e
}
function settle(): void { vi.advanceTimersByTime(250) }

beforeEach(() => { vi.useFakeTimers(); setup() })
afterEach(() => { vi.useRealTimers() })

describe('table search', () => {
  it('open shows and focuses the bar and calls onOpen; canOpen false keeps it closed', () => {
    openTableSearch()
    expect(hidden('tsearch')).toBe(false)
    expect(document.activeElement).toBe($('tsearch-input'))
    expect(onOpen).toHaveBeenCalledTimes(1)
    setup(() => false)
    openTableSearch()
    expect(hidden('tsearch')).toBe(true)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('applies after a 250 ms pause, once, with the trimmed text', () => {
    openTableSearch()
    type($('tsearch-input'), ' maps ')
    vi.advanceTimersByTime(249)
    expect(apply).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenLastCalledWith({ text: 'maps', caseSensitive: false })
    expect(activeSearch()).toEqual({ text: 'maps', caseSensitive: false })
  })

  it('a new keystroke restarts the pause', () => {
    openTableSearch()
    type($('tsearch-input'), 'ma')
    vi.advanceTimersByTime(200)
    type($('tsearch-input'), 'map')
    vi.advanceTimersByTime(200)
    expect(apply).not.toHaveBeenCalled()
    vi.advanceTimersByTime(50)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenLastCalledWith({ text: 'map', caseSensitive: false })
  })

  it('Enter applies at once and cancels the pending pause', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    key($('tsearch-input'), 'Enter')
    expect(apply).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(500)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('blank or whitespace input applies no search', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    type($('tsearch-input'), '   ')
    settle()
    expect(apply).toHaveBeenLastCalledWith(undefined)
    expect(activeSearch()).toBeUndefined()
  })

  it('Aa toggles case sensitivity and re-applies', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    $('tsearch-case').click()
    expect($('tsearch-case').getAttribute('aria-pressed')).toBe('true')
    expect(apply).toHaveBeenLastCalledWith({ text: 'maps', caseSensitive: true })
  })

  it('Esc closes the bar, clears the search and stops propagation', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    const seen = vi.fn()
    document.addEventListener('keydown', seen)
    const e = key($('tsearch-input'), 'Escape')
    document.removeEventListener('keydown', seen)
    expect(seen).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(true)
    expect(hidden('tsearch')).toBe(true)
    expect(apply).toHaveBeenCalledTimes(2)
    expect(apply).toHaveBeenLastCalledWith(undefined)
    expect(activeSearch()).toBeUndefined()
  })

  it('Esc with nothing applied yet drops the pending pause and applies nothing', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    key($('tsearch-input'), 'Escape')
    vi.advanceTimersByTime(500)
    expect(apply).not.toHaveBeenCalled()
    expect(hidden('tsearch')).toBe(true)
    expect(activeSearch()).toBeUndefined()
  })

  it('wiring twice on the same DOM applies once per Enter', () => {
    wireTableSearch({ apply, canOpen: () => true, onOpen })
    openTableSearch()
    type($('tsearch-input'), 'maps')
    key($('tsearch-input'), 'Enter')
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('reopening after Esc restores the last text, selected, and re-applies it', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    $('tsearch-case').click()
    key($('tsearch-input'), 'Escape')
    apply.mockClear()
    openTableSearch()
    const input = $<HTMLInputElement>('tsearch-input')
    expect(hidden('tsearch')).toBe(false)
    expect(input.value).toBe('maps')
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4])
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenLastCalledWith({ text: 'maps', caseSensitive: true })
    expect(activeSearch()).toEqual({ text: 'maps', caseSensitive: true })
  })

  it('reopening while already open does not re-apply', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    openTableSearch()
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('bar x clears the search and cancels a pending pause', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    type($('tsearch-input'), 'mapsx')
    $('tsearch-close').click()
    vi.advanceTimersByTime(500)
    expect(apply).toHaveBeenCalledTimes(2)
    expect(apply).toHaveBeenLastCalledWith(undefined)
    expect(hidden('tsearch')).toBe(true)
    expect(activeSearch()).toBeUndefined()
  })

  it('resetTableSearch clears without applying', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    apply.mockClear()
    resetTableSearch()
    expect(apply).not.toHaveBeenCalled()
    expect($<HTMLInputElement>('tsearch-input').value).toBe('')
    expect(hidden('tsearch')).toBe(true)
    expect(activeSearch()).toBeUndefined()
    openTableSearch() // a new run starts blank: nothing to restore
    expect($<HTMLInputElement>('tsearch-input').value).toBe('')
    expect(apply).not.toHaveBeenCalled()
  })

  it('setTableSearchCount writes "N rows"', () => {
    setTableSearchCount(37)
    expect($('tsearch-count').textContent).toBe('37 rows')
    setTableSearchCount(undefined)
    expect($('tsearch-count').textContent).toBe('')
  })
})
