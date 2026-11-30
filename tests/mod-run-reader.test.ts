import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, realpathSync, truncateSync, renameSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import * as realFs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readModRun } from '../src/main/mod-run-reader'

import { resolveAnubeeDir } from '../src/main/anubee-dir'

const FIX = resolve(resolveAnubeeDir()!, 'tools/mod-view/testdata')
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

const spyFs = (): { fs: any; calls: Array<[string, string]> } => {
  const calls: Array<[string, string]> = []
  const fs = new Proxy(realFs, {
    get(t, k) {
      const v = (t as any)[k]
      return typeof v === 'function'
        ? (...a: any[]) => { calls.push([String(k), typeof a[0] === 'string' ? a[0] : '']); return v.apply(t, a) }
        : v
    },
  })
  return { fs, calls }
}

describe('readModRun', () => {
  it('reads the run, sidecars and the lab profile, never touching payloads', async () => {
    const { fs, calls } = spyFs()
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
    const r = realpathSync(run)
    const rl = realpathSync(lab)
    const rp = (d: string): [string, string] => ['realpath', d]
    const op = (f: string): [string, string] => ['open', f]
    // each open is followed by a readlink of its own descriptor
    const seen = calls.map(([m, x]): [string, string] => [m, m === 'readlink' ? x.replace(/\d+$/, 'N') : x])
    const rl_ = (): [string, string] => ['readlink', '/proc/self/fd/N']
    expect(seen).toEqual([
      rp(r), op(join(r, 'run.jsonl')), rl_(),
      rp(r), // the run folder, for its sidecars
      rp(r), op(join(r, 'run.jsonl.marks')), rl_(),
      rp(r), op(join(r, 'meta.txt')), rl_(),
      rp(r), op(join(r, 'badging.txt')), rl_(),
      rp(r), op(join(r, 'noise-profile.json')),
      rp(join(rl, 'runs')), op(join(rl, 'runs', 'noise-profile.json')),
      rp(rl), op(join(rl, 'noise-profile.json')), rl_(),
    ])
    for (const [m] of calls) expect(['realpath', 'open', 'readlink']).toContain(m)
    for (const [, x] of calls) expect(x.toLowerCase()).not.toContain('payloads')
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

  it('the marks fallback strips whatever the last extension is, like the CLI', async () => {
    rmSync(jsonl + '.marks')
    const j = join(run, 'x.json')
    writeFileSync(j, readFileSync(jsonl))
    writeFileSync(join(run, 'x.marks'), 'm')
    const p = await readModRun(j, {})
    expect(p.marksText).toBe('m')
    expect(p.sidecarsFound).toContain('x.marks')
  })

  it('a profile whose version is not 1 is skipped with a note', async () => {
    const bad = join(run, 'noise-profile.json')
    writeFileSync(bad, '{"version":2}')
    const p = await readModRun(jsonl, {})
    expect(p.notes).toContain('noise-profile.json has an unsupported version; skipped')
    expect(p.profileSource).toBe('lab folder')
    writeFileSync(bad, '{"apps":[]}')
    expect((await readModRun(jsonl, {})).notes).toContain('noise-profile.json has an unsupported version; skipped')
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

  describe('hardening', () => {
    it('refuses a run reached through a symlinked parent that points into payloads', async () => {
      writeFileSync(join(run, 'payloads', 'meta.txt'), 'x')
      writeFileSync(join(run, 'payloads', 'x.jsonl'), '{"type":"net"}\n')
      symlinkSync(join(run, 'payloads'), join(lab, 'alias'))
      const { fs, calls } = spyFs()
      await expect(readModRun(join(lab, 'alias', 'x.jsonl'), { fs })).rejects.toThrow()
      expect(calls.filter(([m]) => m === 'open')).toEqual([])
    })
    it('refuses a chosen profile reached through such a link, with a note', async () => {
      writeFileSync(join(run, 'payloads', 'p.json'), '{"version":1}')
      symlinkSync(join(run, 'payloads'), join(lab, 'alias'))
      const p = await readModRun(jsonl, { chosen: join(lab, 'alias', 'p.json') })
      expect(p.profileSource).toBe('lab folder')
      expect(p.notes).toContain('p.json is inside a payloads folder; not read')
    })
    it('matches payloads case-insensitively', async () => {
      mkdirSync(join(lab, 'Payloads'))
      writeFileSync(join(lab, 'Payloads', 'x.jsonl'), '{"type":"net"}\n')
      await expect(readModRun(join(lab, 'Payloads', 'x.jsonl'), {})).rejects.toThrow()
    })
    it('skips a deeply nested noise profile, next to the run and as chosen, and the payload still clones', async () => {
      const deep = '{"a":'.repeat(500_000) + '1' + '}'.repeat(500_000)
      writeFileSync(join(run, 'noise-profile.json'), deep)
      const chosen = join(lab, 'deep.json')
      writeFileSync(chosen, deep)
      const p = await readModRun(jsonl, { chosen })
      expect(p.profileSource).toBe('lab folder')
      expect(p.notes).toContain('deep.json is not valid JSON; skipped')
      expect(p.notes).toContain('noise-profile.json is not valid JSON; skipped')
      expect(() => structuredClone(p)).not.toThrow()
    })
    it('refuses a file whose ancestor was swapped for a link after the path was resolved', async () => {
      const a = join(lab, 'a')
      mkdirSync(a)
      writeFileSync(join(a, 'run.jsonl'), '{"type":"net"}\n')
      writeFileSync(join(a, 'meta.txt'), readFileSync(join(FIX, 'meta-basic.txt')))
      writeFileSync(join(run, 'payloads', 'meta.txt'), readFileSync(join(FIX, 'meta-basic.txt')))
      const fs = {
        realpath: realFs.realpath,
        open: async (p: string, f: number) => {
          if (p.endsWith('meta.txt') && !symlinkDone.v) {
            symlinkDone.v = true
            renameSync(a, a + '_old')
            symlinkSync(join(run, 'payloads'), a)
          }
          return realFs.open(p, f)
        },
      }
      const symlinkDone = { v: false }
      const p = await readModRun(join(a, 'run.jsonl'), { fs: fs as any })
      expect(p.meta).toBeNull()
      expect(p.notes).toContain('meta.txt is inside a payloads folder; not read')
    })
    it('skips absurdly nested lines so the payload can cross IPC', async () => {
      writeFileSync(jsonl, '{"type":"net"}\n' + '['.repeat(200_000) + ']'.repeat(200_000) + '\n{"a":' .repeat(1) + '{"a":'.repeat(300) + '1' + '}'.repeat(300) + '}\n')
      const p = await readModRun(jsonl, {})
      expect(p.records).toHaveLength(1)
      expect(p.skippedLines).toBe(2)
      expect(() => structuredClone(p)).not.toThrow()
    })
    it('does not count brackets inside strings as nesting', async () => {
      writeFileSync(jsonl, JSON.stringify({ type: 'net', s: '['.repeat(1000) }) + '\n')
      expect((await readModRun(jsonl, {})).records).toHaveLength(1)
    })
    it('keeps __proto__ as an own key with no inherited property', async () => {
      writeFileSync(jsonl,
        '{"type":"net","__proto__":{"polluted":1}}\n{"type":"net","\\ud800":1,"__proto__":{"polluted":1}}\n')
      const p = await readModRun(jsonl, {})
      for (const r of p.records as any[]) {
        expect(Object.getPrototypeOf(r)).toBe(Object.prototype)
        expect(r.polluted).toBeUndefined()
        expect(Object.keys(r)).toContain('__proto__')
      }
      expect(({} as any).polluted).toBeUndefined()
    })
    it('treats \\r\\n, bare \\r and \\n as line breaks', async () => {
      writeFileSync(jsonl, '{"type":"net","n":1}\r{"type":"net","n":2}\r\n{"type":"net","n":3}\n')
      const p = await readModRun(jsonl, {})
      expect(p.records.map((r: any) => r.n)).toEqual([1, 2, 3])
      expect(p.skippedLines).toBe(0)
    })
    it('throws a clear error for a run over 256 MiB', async () => {
      truncateSync(jsonl, 257 * 1024 * 1024)
      await expect(readModRun(jsonl, {})).rejects.toThrow("This run file is larger than 256 MiB; the Mod tab can't open it yet")
    })
    it('refuses a FIFO as a sidecar without blocking', async () => {
      rmSync(join(run, 'meta.txt'))
      execFileSync('mkfifo', [join(run, 'meta.txt')])
      const p = await readModRun(jsonl, {})
      expect(p.meta).toBeNull()
      expect(p.notes).toContain('meta.txt is not a regular file; not read')
    })
    it('stops reading a file that grew past the cap after it was stat-ed', async () => {
      const fake = {
        realpath: realFs.realpath,
        open: async (p: string, f: number) => !p.endsWith('badging.txt') ? realFs.open(p, f) : ({
          stat: async () => ({ isFile: () => true, size: 10 }),
          read: async (b: Buffer, o: number, l: number) => { b.fill(97, o, o + l); return { bytesRead: l } },
          close: async () => undefined,
        }),
      }
      const p = await readModRun(jsonl, { fs: fake as any })
      expect(p.badging).toBeNull()
      expect(p.notes).toContain('badging.txt is over 4 MiB; not read')
    })
  })
})
