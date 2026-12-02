import { describe, it, expect } from 'vitest'
import { matchSequences, SequenceMatcher, type Rule } from '../src/shared/rasp-heuristics'
import type { SyscallEvent } from '../src/shared/events'

const APP = [{ frame: 0, addr: '0x1000', symbol: 'libc.so!openat+0x8' },
             { frame: 1, addr: '0x2100', symbol: 'libsentinel.so!scan+0x100' }]

function ev(id: number, syscall: string, path: string, over: Partial<SyscallEvent> = {}): SyscallEvent {
  return {
    type: 'syscall', id, pid: 100, tid: 100, syscall_nr: 0, syscall,
    args: [], retval: 0, string_args: { '1': path }, fd_args: {}, decoded_args: {},
    backtrace: APP, ...over,
  } as SyscallEvent
}

const seq: Rule = {
  id: 'hook-frida-scan', category: 'hook', confidence: 0.95, rationale: 'maps scan then frida probe',
  enabled: true, source: 'builtin', correlate: 'module+tid', maxGap: 5, mode: 'ordered', minOccurrences: 1,
  steps: [
    { syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: '/proc/self/maps$' },
    { syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: 'frida' },
  ],
}

const benign: Rule = {
  id: 'benign-probe', category: 'custom', confidence: 0.1, rationale: 'benign lib open',
  enabled: true, source: 'builtin', correlate: 'module+tid', maxGap: 5, mode: 'ordered', minOccurrences: 1,
  steps: [{ syscalls: ['openat'], field: 'string_args', op: 'path_matches', value: '/data/benign' }],
}

describe('per-step match evidence', () => {
  it("records each step's event, tid and gap for an ordered rule", () => {
    const { hits } = matchSequences([seq], [ev(1, 'openat', '/proc/self/maps'), ev(2, 'openat', '/data/frida-agent.so')])
    expect(hits[0].steps).toEqual([
      { step: 0, eventId: 1, tid: 100, gap: null },
      { step: 1, eventId: 2, tid: 100, gap: 0 },
    ])
  })

  it('counts a rule-relevant event between steps in the gap', () => {
    const { hits } = matchSequences([seq, benign], [
      ev(1, 'openat', '/proc/self/maps'), ev(2, 'openat', '/data/benign'), ev(3, 'openat', '/data/frida-agent.so'),
    ])
    const h = hits.find(x => x.ruleId === 'hook-frida-scan')!
    expect(h.steps).toEqual([
      { step: 0, eventId: 1, tid: 100, gap: null },
      { step: 1, eventId: 3, tid: 100, gap: 1 },
    ])
  })

  it('records the step index each event satisfied in unordered mode', () => {
    const { hits } = matchSequences([{ ...seq, mode: 'unordered' }], [
      ev(1, 'openat', '/data/frida-agent.so'), ev(2, 'openat', '/proc/self/maps'),
    ])
    expect(hits[0].steps).toEqual([
      { step: 1, eventId: 1, tid: 100, gap: null },
      { step: 0, eventId: 2, tid: 100, gap: 0 },
    ])
  })

  it('records a single step for a one-step rule', () => {
    const { hits } = matchSequences([benign], [ev(7, 'openat', '/data/benign', { tid: 9 })])
    expect(hits[0].steps).toEqual([{ step: 0, eventId: 7, tid: 9, gap: null }])
  })

  it('drain hands over completed hits once', () => {
    const m = new SequenceMatcher([seq])
    m.push(ev(1, 'openat', '/proc/self/maps'))
    expect(m.drain()).toEqual([])
    m.push(ev(2, 'openat', '/data/frida-agent.so'))
    expect(m.drain()).toHaveLength(1)
    expect(m.drain()).toEqual([])
    expect(m.finish().hits).toEqual([])
  })
})
