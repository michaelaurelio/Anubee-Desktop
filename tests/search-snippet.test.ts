// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { trimAround, writeHighlighted } from '../src/renderer/search-snippet'

describe('search snippet', () => {
  it('trimAround keeps context before the match and marks cuts', () => {
    const long = 'a'.repeat(400) + 'MAGISK' + 'b'.repeat(100)
    const t = trimAround(long, 'magisk', false)
    expect(t.startsWith('…')).toBe(true)
    expect(t).toContain('MAGISK')
    expect(t.length).toBeLessThanOrEqual(122)
    expect(trimAround('short magisk', 'magisk', false)).toBe('short magisk')
  })
  it('trimAround leaves long text without a match from the start', () => {
    const t = trimAround('x'.repeat(300), 'zzz', false)
    expect(t).toBe('x'.repeat(300))
  })
  it('writeHighlighted marks every literal occurrence as text', () => {
    const el = document.createElement('span')
    expect(writeHighlighted(el, '<img src=x>a.b a.b', 'a.b', false)).toBe(2)
    expect(el.querySelector('img')).toBeNull()
    expect(el.textContent).toBe('<img src=x>a.b a.b')
    expect(el.querySelectorAll('mark')).toHaveLength(2)
    expect(writeHighlighted(el, 'AxB', 'a.b', false)).toBe(0)
    expect(writeHighlighted(el, 'Magisk', 'magisk', true)).toBe(0)
  })
})
