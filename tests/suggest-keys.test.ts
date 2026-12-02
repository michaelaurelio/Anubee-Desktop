// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { keyAction } from '../src/renderer/suggest-keys'

const k = (key: string, over: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; target: EventTarget | null }> = {}) =>
  keyAction({ key, ctrlKey: false, metaKey: false, altKey: false, target: document.body, ...over })

describe('keyAction', () => {
  it('maps every Suggestions key', () => {
    expect(k('j')).toBe('next')
    expect(k('k')).toBe('prev')
    expect(k('ArrowDown')).toBe('recNext')
    expect(k('ArrowUp')).toBe('recPrev')
    expect(k('c')).toBe('confirm')
    expect(k('r')).toBe('reject')
    expect(k('u')).toBe('undo')
    expect(k('x')).toBe('toggleBatch')
    expect(k('f')).toBe('filter')
    expect(k('Escape')).toBe('escape')
    expect(k('Enter', { ctrlKey: true })).toBe('openGraph')
    expect(k('Enter', { metaKey: true })).toBe('openGraph')
    expect(k('Enter')).toBeNull()
    expect(k('q')).toBeNull()
  })

  it('ignores keys typed in an input', () => {
    const input = document.createElement('input')
    const area = document.createElement('textarea')
    const sel = document.createElement('select')
    const editable = document.createElement('div')
    editable.contentEditable = 'true'
    for (const target of [input, area, sel, editable]) {
      expect(k('c', { target })).toBeNull()
      expect(k('j', { target })).toBeNull()
      expect(k('Enter', { ctrlKey: true, target })).toBeNull()
    }
  })

  it('ignores c with ctrl', () => {
    expect(k('c', { ctrlKey: true })).toBeNull()
    expect(k('c', { metaKey: true })).toBeNull()
    expect(k('j', { altKey: true })).toBeNull()
    expect(k('Enter', { ctrlKey: true, altKey: true })).toBeNull()
  })
})
