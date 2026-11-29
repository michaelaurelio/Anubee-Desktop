// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { wireFindKeys } from '../src/renderer/find-keys'

function hooks(blocked = false): { onFind: Mock<() => void>; onGraphFind: Mock<() => void>; blocked: () => boolean } {
  return { onFind: vi.fn<() => void>(), onGraphFind: vi.fn<() => void>(), blocked: () => blocked }
}

function press(
  target: EventTarget,
  key: string,
  opts: { code?: string; ctrlKey?: boolean; shiftKey?: boolean; metaKey?: boolean; altKey?: boolean } = {},
): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', {
    key,
    code: opts.code ?? 'KeyF',
    ctrlKey: opts.ctrlKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    metaKey: opts.metaKey ?? false,
    altKey: opts.altKey ?? false,
    bubbles: true,
    cancelable: true,
  })
  target.dispatchEvent(ev)
  return ev
}

describe('wireFindKeys', () => {
  let unwire: (() => void) | undefined

  beforeEach(() => {
    document.body.innerHTML = '<input id="funnel" type="text" />'
  })

  afterEach(() => {
    unwire?.()
    unwire = undefined
  })

  it('Ctrl+F opens the search popup and prevents the default', () => {
    const h = hooks()
    unwire = wireFindKeys(h)
    const ev = press(document, 'f', { ctrlKey: true })
    expect(h.onFind).toHaveBeenCalledTimes(1)
    expect(h.onGraphFind).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(true)
  })

  it('Ctrl+Shift+F (key "F") opens graph find', () => {
    const h = hooks()
    unwire = wireFindKeys(h)
    const ev = press(document, 'F', { ctrlKey: true, shiftKey: true })
    expect(h.onGraphFind).toHaveBeenCalledTimes(1)
    expect(h.onFind).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(true)
  })

  it('Meta+F works like Ctrl+F', () => {
    const h = hooks()
    unwire = wireFindKeys(h)
    const ev = press(document, 'f', { metaKey: true })
    expect(h.onFind).toHaveBeenCalledTimes(1)
    expect(h.onGraphFind).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(true)
  })

  it('fires from inside another input', () => {
    const h = hooks()
    unwire = wireFindKeys(h)
    const funnel = document.getElementById('funnel') as HTMLInputElement
    press(funnel, 'f', { ctrlKey: true })
    expect(h.onFind).toHaveBeenCalledTimes(1)
  })

  it('ignores plain f and Ctrl+Alt+F', () => {
    const h = hooks()
    unwire = wireFindKeys(h)
    const plain = press(document, 'f')
    const alt = press(document, 'f', { ctrlKey: true, altKey: true })
    expect(h.onFind).not.toHaveBeenCalled()
    expect(h.onGraphFind).not.toHaveBeenCalled()
    expect(plain.defaultPrevented).toBe(false)
    expect(alt.defaultPrevented).toBe(false)
  })

  it('does nothing while blocked', () => {
    const h = hooks(true)
    unwire = wireFindKeys(h)
    const ctrl = press(document, 'f', { ctrlKey: true })
    const graph = press(document, 'F', { ctrlKey: true, shiftKey: true })
    expect(h.onFind).not.toHaveBeenCalled()
    expect(h.onGraphFind).not.toHaveBeenCalled()
    expect(ctrl.defaultPrevented).toBe(false)
    expect(graph.defaultPrevented).toBe(false)
  })

  it('unwire removes the listener', () => {
    const h = hooks()
    const stop = wireFindKeys(h)
    stop()
    const ev = press(document, 'f', { ctrlKey: true })
    expect(h.onFind).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(false)
  })

  it('ignores a typed letter other than f even when the physical key is F (Dvorak Ctrl+U)', () => {
    const h = hooks()
    unwire = wireFindKeys(h)
    const ev = press(document, 'u', { ctrlKey: true, code: 'KeyF' })
    expect(h.onFind).not.toHaveBeenCalled()
    expect(h.onGraphFind).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(false)
  })

  it('falls back to the physical key for a non-Latin layout (Cyrillic a on KeyF)', () => {
    const h = hooks()
    unwire = wireFindKeys(h)
    const ev = press(document, 'а', { ctrlKey: true, code: 'KeyF' })
    expect(h.onFind).toHaveBeenCalledTimes(1)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('Ctrl+Shift+f with a lowercase key routes to graph find', () => {
    const h = hooks()
    unwire = wireFindKeys(h)
    const ev = press(document, 'f', { ctrlKey: true, shiftKey: true })
    expect(h.onGraphFind).toHaveBeenCalledTimes(1)
    expect(h.onFind).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(true)
  })

  it('tolerates a keydown event with no key value', () => {
    const h = hooks()
    unwire = wireFindKeys(h)
    const ev = new KeyboardEvent('keydown', { code: 'KeyA', ctrlKey: true, bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'key', { value: undefined })
    expect(() => document.dispatchEvent(ev)).not.toThrow()
    expect(h.onFind).not.toHaveBeenCalled()
    expect(h.onGraphFind).not.toHaveBeenCalled()
  })
})
