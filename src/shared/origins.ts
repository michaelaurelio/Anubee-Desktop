// The offset origin row behind a native node's offset popup, plus the hex math
// (module-relative = addr - load_base, the ghidra image-base offset) and the
// copy / JSON shaping. Electron-free and DB-free so it is unit-tested in
// isolation and shared by the store, the renderer, and (later) the Session MCP.

export interface OffsetRow {
  module: string                       // library basename, e.g. 'libexample.so'
  offset: string                       // module-relative, 0x-hex (ghidra offset)
  symbol: string | null                // resolved symbol, if any
  syscall: string                      // the syscall this call-site row is for
  argsSample: Record<string, string>   // decoded args of a representative event
  count: number                        // events for this (offset, syscall)
  sampleEventId: number                // id of a representative event for row-expand
}

export interface OriginBlob {
  node: string                         // the native function node id
  offsets: OffsetRow[]
}

// '0x1a0' | '1a0' -> 0x1a0n; null if not clean hex.
export function parseHexAddr(s: string): bigint | null {
  const body = s.startsWith('0x') || s.startsWith('0X') ? s.slice(2) : s
  if (body.length === 0 || !/^[0-9a-fA-F]+$/.test(body)) return null
  return BigInt('0x' + body)
}

// Module-relative offset as 0x-hex.
export function moduleRelative(addr: bigint, base: bigint): string {
  return '0x' + (addr - base).toString(16)
}

// Plain-text copy: 'libexample.so + 0x4a1c0' (paste into ghidra goto).
export function copyText(row: OffsetRow): string {
  return `${row.module} + ${row.offset}`
}

export function rowJson(row: OffsetRow): string {
  return JSON.stringify(row)
}

export function blobJson(blob: OriginBlob): string {
  return JSON.stringify(blob)
}

// The load-base lookup key: "<pid>|<module basename>" -> base address, owned by
// the store at ingest.
export function baseKey(pid: number, module: string): string {
  return `${pid}|${module}`
}

// A java_stack entry -> class/method (+ optional dex pc). Accepts both
// 'com.x.Cls.method+0x1a' and 'com.x.Cls.method(+0x1a)'. Coordinates only.
export interface JavaFrame { kind: 'java'; class: string; method: string; dexpc?: string }

export function parseJavaFrame(s: string): JavaFrame {
  const m = /^(.*?)\(?(\+0x[0-9a-fA-F]+)?\)?$/.exec(s.trim())
  const body = m ? m[1] : s
  const dexpc = m?.[2] ? m[2].slice(1) : undefined
  const dot = body.lastIndexOf('.')
  const f: JavaFrame = dot < 0
    ? { kind: 'java', class: '', method: body }
    : { kind: 'java', class: body.slice(0, dot), method: body.slice(dot + 1) }
  if (dexpc !== undefined) f.dexpc = dexpc
  return f
}
