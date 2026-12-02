// "Why it matched": for one event and the rule step it satisfied, which value
// met the step's predicate and where in it, plus the retval condition and the
// frame the finding was attributed to. Display only - the matcher stays the
// scoring authority; this re-derives the explanation for one record.
import type { SyscallEvent } from './events'
import type { RetvalOp, RuleField, RuleStep } from './rasp-rules'
import { argNum, hexList } from './rasp-rules'
import { normalizeFdValue } from './rasp-matcher'
import { nativeNodeId } from './graph-shape'

export interface StepExplain {
  syscallOk: boolean
  field?: RuleField
  key?: string
  value?: string
  span?: [number, number]   // into `value`; absent = nothing to highlight
  retval?: { op: RetvalOp; want: number; actual: number | null; ok: boolean }
}

// The (key, value) pairs a field contributes, in the same shape the matcher
// tests: fd values unwrapped, unresolved fds dropped.
function entriesOf(field: RuleField, e: SyscallEvent): [string | undefined, string][] {
  switch (field) {
    case 'string_args': return Object.entries(e.string_args ?? {})
    case 'decoded_args': return Object.entries(e.decoded_args ?? {})
    case 'fd_args': return Object.entries(e.fd_args ?? {})
      .map(([k, v]): [string, string | null] => [k, normalizeFdValue(v)])
      .filter((kv): kv is [string, string] => kv[1] !== null)
    case 'args': return (e.args ?? []).map((v, i): [string, string] => [String(i), v])
    case 'sock_addr': return e.sock_addr != null ? [[undefined, e.sock_addr]] : []
  }
}

function retvalOk(op: RetvalOp, want: number, actual: number | null): boolean {
  if (actual === null) return false
  switch (op) {
    case 'eq': return actual === want
    case 'ne': return actual !== want
    case 'lt': return actual < want
    case 'ge': return actual >= want
  }
}

function withKey(out: StepExplain, key: string | undefined, value: string, span?: [number, number]): StepExplain {
  if (key !== undefined) out.key = key
  out.value = value
  if (span) out.span = span
  return out
}

export function explainStep(step: RuleStep, e: SyscallEvent): StepExplain {
  const out: StepExplain = { syscallOk: step.syscalls.includes(e.syscall) }
  if (step.retval) {
    const actual = e.retval ?? null
    out.retval = { op: step.retval.op, want: step.retval.value, actual, ok: retvalOk(step.retval.op, step.retval.value, actual) }
  }
  if (step.op === 'any' || step.value === undefined) return out

  if (step.op === 'arg_hex_eq' || step.op === 'arg_hex_in') {
    const idx = step.argIndex ?? 0
    out.field = 'args'
    out.key = String(idx)
    const v = e.args?.[idx]
    if (v === undefined) return out
    const want = step.op === 'arg_hex_eq' ? [step.value] : hexList(step.value)
    return withKey(out, out.key, v, want.some(x => argNum(x) === argNum(v)) ? [0, v.length] : undefined)
  }

  if (step.field === undefined) return out
  out.field = step.field
  const entries = entriesOf(step.field, e)
  if (entries.length === 0) return out
  if (step.op === 'equals') {
    const hit = entries.find(([, v]) => v === step.value)
    return hit ? withKey(out, hit[0], hit[1], [0, hit[1].length]) : withKey(out, entries[0][0], entries[0][1])
  }
  // path_matches. DuckDB matched with RE2; JS may reject a pattern RE2 accepts
  // (or vice versa), and then the value shows without a highlight.
  let re: RegExp
  try { re = new RegExp(step.value, 'i') } catch { return withKey(out, entries[0][0], entries[0][1]) }
  for (const [k, v] of entries) {
    const m = re.exec(v)
    if (m) return withKey(out, k, v, [m.index, m.index + m[0].length])
  }
  return withKey(out, entries[0][0], entries[0][1])
}

// The same suffix chainOf strips, so the comparison sees the id attribution built.
const DEXPC = /\+0x[0-9a-fA-F]+$/

// The frame a finding's target names, in this event's stacks: the innermost
// backtrace frame for a `nat:` target, the first matching java_stack line for a
// `java:` target. Null for a synthetic `rasp:` target (its caller was truncated)
// or when this event's stacks do not contain it.
export function attributedFrame(e: SyscallEvent, target: string): { stack: 'backtrace' | 'java'; index: number } | null {
  if (target.startsWith('nat:')) {
    const i = (e.backtrace ?? []).findIndex(f => nativeNodeId(f.symbol) === target)
    return i < 0 ? null : { stack: 'backtrace', index: i }
  }
  if (target.startsWith('java:')) {
    const method = target.slice('java:'.length)
    const i = (e.java_stack ?? []).findIndex(m => m.replace(DEXPC, '') === method)
    return i < 0 ? null : { stack: 'java', index: i }
  }
  return null
}
