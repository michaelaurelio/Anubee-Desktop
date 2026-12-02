import { describe, it, expect, vi } from 'vitest'
import { wireModRun, viewAfterLoad, hidesTable, sideShown } from '../src/renderer/mod-run-wire'

function bridge() {
  const h: { loaded?: (p: unknown) => void; error?: (m: string) => void } = {}
  return { h, b: { onModRunLoaded: (cb: (p: never) => void) => { h.loaded = cb as never }, onModRunError: (cb: (m: string) => void) => { h.error = cb } } }
}

describe('wireModRun', () => {
  it('shows a loaded run and switches to the Run view', () => {
    const { h, b } = bridge(); const show = vi.fn(); const showView = vi.fn()
    wireModRun(b, { show }, showView, vi.fn())
    h.loaded!({ runPath: '/r' })
    expect(show).toHaveBeenCalledWith({ runPath: '/r' })
    expect(showView).toHaveBeenCalledWith('run')
  })
  it('switches to the Run view even when show throws', () => {
    const { h, b } = bridge(); const showView = vi.fn()
    wireModRun(b, { show: () => { throw new Error('boom') } }, showView, vi.fn())
    expect(() => h.loaded!({ runPath: '/r' })).toThrow('boom')
    expect(showView).toHaveBeenCalledWith('run')
  })
  it('toasts a modrun:error and does not switch views', () => {
    const { h, b } = bridge(); const toast = vi.fn(); const showView = vi.fn()
    wireModRun(b, { show: vi.fn() }, showView, toast)
    h.error!('could not read the run')
    expect(toast).toHaveBeenCalledWith('could not read the run')
    expect(showView).not.toHaveBeenCalled()
  })
})

describe('viewAfterLoad', () => {
  it('leaves the Run view for the graph when a syscall run loads', () => expect(viewAfterLoad('run')).toBe('graph'))
  it.each(['graph', 'flame', 'libs'] as const)('keeps %s', v => expect(viewAfterLoad(v)).toBe(v))
})

describe('hidesTable', () => {
  it.each(['libs', 'run', 'suggest'] as const)('%s hides the record table', v => expect(hidesTable(v)).toBe(true))
  it.each(['graph', 'flame'] as const)('%s shows the record table', v => expect(hidesTable(v)).toBe(false))
})

describe('sideShown', () => {
  it.each(['libs', 'run', 'suggest'] as const)('hides an open detail panel in %s', v => expect(sideShown(true, v)).toBe(false))
  it.each(['graph', 'flame'] as const)('shows an open detail panel in %s', v => expect(sideShown(true, v)).toBe(true))
  it.each(['graph', 'flame', 'libs', 'run', 'suggest'] as const)('keeps a closed detail panel closed in %s', v => expect(sideShown(false, v)).toBe(false))
})

describe('viewAfterLoad', () => {
  it('keeps the Suggestions view when a run loads', () => expect(viewAfterLoad('suggest')).toBe('suggest'))
})
