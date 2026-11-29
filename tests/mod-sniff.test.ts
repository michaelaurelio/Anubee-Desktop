import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, openSync, writeSync, closeSync, mkdirSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { isModRun, readHead } from '../src/shared/mod-sniff'
import { resolveAnubeeDir } from '../src/main/anubee-dir'

const MV = resolve(resolveAnubeeDir()!, 'tools/mod-view')
const MOD = createRequire(__filename)(join(MV, 'model.js')).MOD_TYPES as string[]
const FIX = resolve(__dirname, 'fixtures/mod-view')

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'anubee-sniff-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const j = (o: object): string => JSON.stringify(o)

describe('isModRun', () => {
  it('is false for a syscall run even when lib/coverage lines come first', () => {
    const lines = [...Array(50)].map((_, i) => j({ type: i % 2 ? 'lib' : 'coverage' }))
    lines.push(j({ type: 'syscall', nr: 1 }))
    expect(isModRun(lines, MOD)).toBe(false)
  })
  it('is true for the mod fixture', async () => {
    expect(isModRun(await readHead(join(FIX, 'sample-run.jsonl')), MOD)).toBe(true)
  })
  it('is false for a mixed file with call records', () => {
    expect(isModRun([j({ type: 'net' }), j({ type: 'call' })], MOD)).toBe(false)
  })
  it('is false when empty or when nothing is a mod type; ignores junk lines', () => {
    expect(isModRun([], MOD)).toBe(false)
    expect(isModRun(['not json', j({ type: 'lib' })], MOD)).toBe(false)
    expect(isModRun(['not json', '', j({ type: 'net' })], MOD)).toBe(true)
  })
})

describe('readHead', () => {
  it('reads at most maxBytes of a 50 MB file', async () => {
    const p = join(dir, 'big.jsonl')
    const fd = openSync(p, 'w')
    const chunk = Buffer.from(j({ type: 'net', pad: 'x'.repeat(900) }) + '\n')
    for (let n = 0; n < 50 * 1024 * 1024; n += chunk.length) writeSync(fd, chunk)
    closeSync(fd)
    const lines = await readHead(p, 1_048_576, 1_000_000)
    expect(Buffer.byteLength(lines.join('\n'))).toBeLessThanOrEqual(1_048_576)
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) expect(() => JSON.parse(l)).not.toThrow() // no torn last line
  })
  it('stops at maxLines', async () => {
    const p = join(dir, 'a.jsonl')
    writeFileSync(p, [...Array(10)].map(() => j({ type: 'net' })).join('\n') + '\n')
    expect(await readHead(p, 1_048_576, 3)).toHaveLength(3)
    expect(readFileSync(p).length).toBeGreaterThan(0)
  })
  it('refuses a FIFO without blocking, a link, and a payloads path', async () => {
    const fifo = join(dir, 'f.jsonl')
    execFileSync('mkfifo', [fifo])
    await expect(readHead(fifo)).rejects.toThrow()
    const real = join(dir, 'r.jsonl')
    writeFileSync(real, '{"type":"net"}\n')
    symlinkSync(real, join(dir, 'l.jsonl'))
    await expect(readHead(join(dir, 'l.jsonl'))).rejects.toThrow()
    mkdirSync(join(dir, 'Payloads'))
    writeFileSync(join(dir, 'Payloads', 'x.jsonl'), '{"type":"net"}\n')
    await expect(readHead(join(dir, 'Payloads', 'x.jsonl'))).rejects.toThrow()
    symlinkSync(join(dir, 'Payloads'), join(dir, 'alias'))
    await expect(readHead(join(dir, 'alias', 'x.jsonl'))).rejects.toThrow()
  })
  it('splits on bare CR as well', async () => {
    const p = join(dir, 'cr.jsonl')
    writeFileSync(p, '{"type":"net"}\r{"type":"net"}')
    expect(await readHead(p)).toHaveLength(2)
  })
})
