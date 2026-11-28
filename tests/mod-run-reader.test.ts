import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs'
import * as realFs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readModRun } from '../src/main/mod-run-reader'

const FIX = resolve(__dirname, 'fixtures/mod-view')
let lab: string
let run: string
let jsonl: string
beforeEach(() => {
  lab = mkdtempSync(join(tmpdir(), 'anubee-run-'))
  run = join(lab, 'runs', 'r1')
  mkdirSync(join(run, 'payloads'), { recursive: true })
  jsonl = join(run, 'run.jsonl')
  writeFileSync(jsonl, readFileSync(join(FIX, 'sample-run.jsonl')))
  writeFileSync(jsonl + '.marks', readFileSync(join(FIX, 'sample-run.marks')))
  writeFileSync(join(run, 'meta.txt'), readFileSync(join(FIX, 'meta-basic.txt')))
  writeFileSync(join(run, 'badging.txt'), readFileSync(join(FIX, 'badging-basic.txt')))
  writeFileSync(join(run, 'payloads', '0.bin'), 'FAKE PAYLOAD')
  writeFileSync(join(lab, 'noise-profile.json'), readFileSync(join(FIX, 'profile.json')))
})
afterEach(() => { rmSync(lab, { recursive: true, force: true }) })

const spyFs = (): { fs: typeof realFs; paths: string[] } => {
  const paths: string[] = []
  const fs = new Proxy(realFs, {
    get(t, k) {
      const v = (t as any)[k]
      return typeof v === 'function'
        ? (...a: any[]) => { for (const x of a) if (typeof x === 'string') paths.push(x); return v.apply(t, a) }
        : v
    },
  })
  return { fs, paths }
}

describe('readModRun', () => {
  it('reads the run, sidecars and the lab profile, never touching payloads', async () => {
    const { fs, paths } = spyFs()
    const p = await readModRun(jsonl, { fs })
    expect(p.runPath).toBe(jsonl)
    expect(p.records.length).toBeGreaterThan(0)
    expect(p.skippedLines).toBe(0)
    expect(p.marksText).not.toBeNull()
    expect(p.meta).not.toBeNull()
    expect(p.badging?.permissions.length).toBeGreaterThan(0)
    expect(p.profileSource).toBe('lab folder')
    expect(p.profilePath).toBe(join(lab, 'noise-profile.json'))
    expect((p.profile as any).version).toBe(1)
    expect(p.sidecarsFound).toEqual(['run.jsonl.marks', 'meta.txt', 'badging.txt'])
    expect(paths.length).toBeGreaterThan(0)
    for (const x of paths) expect(x).not.toContain('payloads')
  })

  it('refuses a symlinked meta.txt with a note', async () => {
    rmSync(join(run, 'meta.txt'))
    symlinkSync(join(FIX, 'meta-basic.txt'), join(run, 'meta.txt'))
    const p = await readModRun(jsonl, {})
    expect(p.meta).toBeNull()
    expect(p.notes).toContain('meta.txt is a link; not read')
  })

  it('treats a 5 MiB badging.txt as not found, with a note', async () => {
    writeFileSync(join(run, 'badging.txt'), Buffer.alloc(5 * 1024 * 1024, 'a'))
    const p = await readModRun(jsonl, {})
    expect(p.badging).toBeNull()
    expect(p.notes).toContain('badging.txt is over 4 MiB; not read')
  })

  it('falls back to <name>.marks when <name>.jsonl.marks is absent', async () => {
    rmSync(jsonl + '.marks')
    writeFileSync(join(run, 'run.marks'), 'x')
    const p = await readModRun(jsonl, {})
    expect(p.marksText).toBe('x')
    expect(p.sidecarsFound).toContain('run.marks')
  })

  describe('profile order', () => {
    let other: string
    beforeEach(() => {
      other = join(lab, 'other.json')
      writeFileSync(other, JSON.stringify({ version: 1, apps: ['a'], keys: {}, min_apps: 1 }))
    })
    it('chosen wins over everything', async () => {
      writeFileSync(join(run, 'noise-profile.json'), '{"version":1}')
      const p = await readModRun(jsonl, { chosen: other, remembered: other })
      expect(p.profileSource).toBe('chosen')
      expect(p.profilePath).toBe(other)
    })
    it('the run folder beats the lab folder', async () => {
      writeFileSync(join(run, 'noise-profile.json'), '{"version":1}')
      const p = await readModRun(jsonl, {})
      expect(p.profileSource).toBe('next to the run')
    })
    it('finds the parent and grandparent as lab folder', async () => {
      rmSync(join(lab, 'noise-profile.json'))
      writeFileSync(join(lab, 'runs', 'noise-profile.json'), '{"version":1}')
      expect((await readModRun(jsonl, {})).profilePath).toBe(join(lab, 'runs', 'noise-profile.json'))
    })
    it('uses remembered when nothing else is there', async () => {
      rmSync(join(lab, 'noise-profile.json'))
      const p = await readModRun(jsonl, { remembered: other })
      expect(p.profileSource).toBe('remembered')
    })
    it('a missing remembered file adds a note and ends at none', async () => {
      rmSync(join(lab, 'noise-profile.json'))
      const p = await readModRun(jsonl, { remembered: join(lab, 'gone.json') })
      expect(p.profileSource).toBe('none')
      expect(p.profile).toBeNull()
      expect(p.profilePath).toBeNull()
      expect(p.notes).toContain('The remembered noise profile was not found')
    })
    it('a malformed chosen profile adds a note and falls through', async () => {
      writeFileSync(other, '{bad')
      const p = await readModRun(jsonl, { chosen: other })
      expect(p.notes).toContain('other.json is not valid JSON; skipped')
      expect(p.profileSource).toBe('lab folder')
    })
  })

  it('parses hostile bytes without throwing', async () => {
    const good = '{"type":"net","n":1}\n'
    const body = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(good),
      Buffer.from('{"type":"net","s":"a'), Buffer.from([0xff]), Buffer.from('b"}\n'),
      Buffer.from('{"type":"net","\\ud800k":"v\\ud800"}\n'),
      Buffer.from('garbage line\n[1,2]\n\n'),
    ])
    writeFileSync(jsonl, body)
    const p = await readModRun(jsonl, {})
    expect(p.records).toHaveLength(3)
    expect(p.records[0]).toEqual({ type: 'net', n: 1 })
    expect((p.records[1] as any).s).toBe('a�b')
    expect(p.records[2]).toEqual({ type: 'net', '�k': 'v�' })
    expect(p.skippedLines).toBe(2)
  })

  it('reads a 200k-record run in one call', async () => {
    const line = JSON.stringify({ type: 'net', ts_ns: 1, host: '203.0.113.1', port: 443 }) + '\n'
    writeFileSync(jsonl, line.repeat(200_000))
    const t = Date.now()
    const p = await readModRun(jsonl, {})
    expect(p.records).toHaveLength(200_000)
    expect(Date.now() - t).toBeLessThan(5000)
  })

  it('refuses a run path under a payloads folder or a symlink', async () => {
    await expect(readModRun(join(run, 'payloads', '0.bin'), {})).rejects.toThrow()
    const link = join(lab, 'link.jsonl')
    symlinkSync(jsonl, link)
    await expect(readModRun(link, {})).rejects.toThrow()
  })
})
