// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import type { Search } from '@shared/filter'
import {
  wireTableSearch, openTableSearch, activeSearch, resetTableSearch, setTableSearchCount,
} from '../src/renderer/table-search'

const MARKUP =
  '<div id="table"><div class="panel-head">' +
  '<span id="tsearch-chip" class="hidden"><span id="tsearch-chip-text"></span><button id="tsearch-chip-x"></button></span>' +
  '<button id="cols-btn"></button></div>' +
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
    expect(hidden('tsearch-chip')).toBe(false)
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

  it('blank or whitespace input applies no search and hides the chip', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    expect(hidden('tsearch-chip')).toBe(false)
    type($('tsearch-input'), '   ')
    settle()
    expect(apply).toHaveBeenLastCalledWith(undefined)
    expect(hidden('tsearch-chip')).toBe(true)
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

  it('Esc hides the bar but keeps the search and the chip, and stops propagation', () => {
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
    expect(hidden('tsearch-chip')).toBe(false)
    expect($('tsearch-chip-text').textContent).toBe('maps')
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('Esc flushes a pending pause, then hides the bar and keeps the chip', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    key($('tsearch-input'), 'Escape')
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenLastCalledWith({ text: 'maps', caseSensitive: false })
    expect(hidden('tsearch')).toBe(true)
    expect(hidden('tsearch-chip')).toBe(false)
    expect($('tsearch-chip-text').textContent).toBe('maps')
    vi.advanceTimersByTime(500)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('wiring twice on the same DOM applies once per Enter', () => {
    wireTableSearch({ apply, canOpen: () => true, onOpen })
    openTableSearch()
    type($('tsearch-input'), 'maps')
    key($('tsearch-input'), 'Enter')
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('clicking the chip text reopens the bar with the query', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    key($('tsearch-input'), 'Escape')
    $('tsearch-chip-text').click()
    expect(hidden('tsearch')).toBe(false)
    expect($<HTMLInputElement>('tsearch-input').value).toBe('maps')
  })

  it('chip x clears the search', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    $('tsearch-chip-x').click()
    expect(apply).toHaveBeenLastCalledWith(undefined)
    expect(hidden('tsearch-chip')).toBe(true)
    expect(hidden('tsearch')).toBe(true)
    expect(activeSearch()).toBeUndefined()
  })

  it('bar x clears the search and cancels a pending pause', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    $('tsearch-close').click()
    vi.advanceTimersByTime(500)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenLastCalledWith(undefined)
    expect(hidden('tsearch-chip')).toBe(true)
  })

  it('resetTableSearch clears without applying', () => {
    openTableSearch()
    type($('tsearch-input'), 'maps')
    settle()
    apply.mockClear()
    resetTableSearch()
    expect(apply).not.toHaveBeenCalled()
    expect($<HTMLInputElement>('tsearch-input').value).toBe('')
    expect(hidden('tsearch-chip')).toBe(true)
    expect(activeSearch()).toBeUndefined()
  })

  it('writes the query as text, never as markup', () => {
    openTableSearch()
    type($('tsearch-input'), '<img src=x onerror=alert(1)>')
    settle()
    expect($('tsearch-chip-text').querySelector('img')).toBeNull()
    expect($('tsearch-chip-text').textContent).toBe('<img src=x onerror=alert(1)>')
  })

  it('setTableSearchCount writes "N rows"', () => {
    setTableSearchCount(37)
    expect($('tsearch-count').textContent).toBe('37 rows')
    setTableSearchCount(undefined)
    expect($('tsearch-count').textContent).toBe('')
  })
})
