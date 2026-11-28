import { describe, it, expect, vi } from 'vitest'
import { reportOpenError, guardOpen } from '../src/renderer/open-error'

describe('reportOpenError', () => {
  it('toasts the message of an {error} result and returns true', () => {
    const toast = vi.fn()
    expect(reportOpenError({ error: 'This is a mod run' }, toast)).toBe(true)
    expect(toast).toHaveBeenCalledWith('This is a mod run')
  })
  it.each([null, undefined, { runId: 1 }, { kind: 'mod', runPath: '/r' }, { canceled: true }, { error: '' }, { error: 5 }])(
    'stays silent for %j', r => {
      const toast = vi.fn()
      expect(reportOpenError(r, toast)).toBe(false)
      expect(toast).not.toHaveBeenCalled()
    })
})

describe('guardOpen', () => {
  it('passes a result through and reports its {error}', async () => {
    const toast = vi.fn()
    expect(await guardOpen(async () => ({ error: 'refused' }), toast)).toEqual({ error: 'refused' })
    expect(toast).toHaveBeenCalledWith('refused')
  })
  it('turns a rejection (compare refusal) into a toast and resolves undefined', async () => {
    const toast = vi.fn()
    expect(await guardOpen(async () => { throw new Error('This is a mod run; open it with Open JSONL') }, toast)).toBeUndefined()
    expect(toast).toHaveBeenCalledWith('This is a mod run; open it with Open JSONL')
  })
  it('does not toast a success', async () => {
    const toast = vi.fn()
    await guardOpen(async () => ({ runId: 1 }), toast)
    expect(toast).not.toHaveBeenCalled()
  })
})
