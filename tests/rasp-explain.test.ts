import { describe, it, expect } from 'vitest'
import { explainStep, attributedFrame } from '../src/shared/rasp-explain'
import type { RuleStep } from '../src/shared/rasp-heuristics'
import type { SyscallEvent } from '@shared/events'

function ev(over: Partial<SyscallEvent> = {}): SyscallEvent {
  return {
    type: 'syscall', id: 1, pid: 100, tid: 100, syscall_nr: 0, syscall: 'openat',
    args: ['0xffffff9c', '0x0'], retval: 3, string_args: { '1': '/system/xbin/su' }, fd_args: {}, decoded_args: {},
    backtrace: [
      { frame: 0, addr: '0x1000', symbol: 'libc.so!openat+0x8' },
      { frame: 1, addr: '0x2100', symbol: 'libexample.so!check_su+0x10' },
      { frame: 2, addr: '0x2200', symbol: 'libexample.so!check_su+0x40' },
    ],
    java_stack: ['android.app.Activity.performCreate', 'dev.anubee.detector.RootCheck.run+0x1a'],
    ...over,
  } as SyscallEvent
}

describe('explainStep', () => {
  it('path_matches highlights the matched substring', () => {
    const step: RuleStep = { syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: '/(su|magisk)$' }
    expect(explainStep(step, ev())).toEqual({
      syscallOk: true, field: 'string_args', key: '1', value: '/system/xbin/su', span: [12, 15],
    })
  })

  it('equals highlights the whole value', () => {
    const step: RuleStep = { syscalls: ['openat'], field: 'string_args', op: 'equals', value: '/system/xbin/su' }
    expect(explainStep(step, ev())).toMatchObject({ key: '1', value: '/system/xbin/su', span: [0, 15] })
  })

  it('arg_hex_in matches a decimal-spelled arg', () => {
    const step: RuleStep = { syscalls: ['ptrace'], field: 'args', op: 'arg_hex_in', argIndex: 0, value: '0x0 0x10' }
    const out = explainStep(step, ev({ syscall: 'ptrace', args: ['16', '0'] }))
    expect(out).toEqual({ syscallOk: true, field: 'args', key: '0', value: '16', span: [0, 2] })
  })

  it('any highlights nothing', () => {
    const step: RuleStep = { syscalls: ['openat', 'fork'], op: 'any' }
    expect(explainStep(step, ev())).toEqual({ syscallOk: true })
  })

  it('fd_args value is unwrapped before matching', () => {
    const step: RuleStep = { syscalls: ['read'], field: 'fd_args', op: 'path_matches', value: 'status$' }
    const out = explainStep(step, ev({ syscall: 'read', string_args: {}, fd_args: { '0': 'fd=5 </proc/self/status>' } }))
    expect(out).toMatchObject({ field: 'fd_args', key: '0', value: '/proc/self/status', span: [11, 17] })
  })

  it('an uncompilable pattern yields no span', () => {
    const step: RuleStep = { syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: '[' }
    const out = explainStep(step, ev())
    expect(out).toMatchObject({ key: '1', value: '/system/xbin/su' })
    expect(out.span).toBeUndefined()
  })

  it('reports retval condition and actual', () => {
    const step: RuleStep = { syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: 'su$', retval: { op: 'ge', value: 0 } }
    expect(explainStep(step, ev({ retval: -2 })).retval).toEqual({ op: 'ge', want: 0, actual: -2, ok: false })
    expect(explainStep(step, ev()).retval).toEqual({ op: 'ge', want: 0, actual: 3, ok: true })
  })

  it('flags a syscall outside the step', () => {
    const step: RuleStep = { syscalls: ['access'], op: 'any' }
    expect(explainStep(step, ev()).syscallOk).toBe(false)
  })
})

describe('attributedFrame', () => {
  it('attributedFrame finds the innermost app frame', () => {
    expect(attributedFrame(ev(), 'nat:libexample.so!check_su')).toEqual({ stack: 'backtrace', index: 1 })
  })

  it('attributedFrame finds a java frame', () => {
    expect(attributedFrame(ev(), 'java:dev.anubee.detector.RootCheck.run')).toEqual({ stack: 'java', index: 1 })
  })

  it('attributedFrame returns null for an unattributed target', () => {
    expect(attributedFrame(ev(), 'rasp:unattributed:root')).toBeNull()
    expect(attributedFrame(ev(), 'nat:libother.so!f')).toBeNull()
  })
})
