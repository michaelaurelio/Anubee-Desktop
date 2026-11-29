import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { routePrimary, guardNonPrimary, isAttackUrl, MOD_RUN_REFUSAL, ModRunGate, ingestGuarded, reloadRun, chooseProfileRun } from '../src/main/mod-routing'

const payload = { runPath: '/r/run.jsonl' } as never

function deps(mod: boolean, headErr?: Error) {
  return {
    readHead: vi.fn(async () => { if (headErr) throw headErr; return ['x'] }),
    isModRun: vi.fn(() => mod),
    readModRun: vi.fn(async () => payload),
    rememberedProfile: vi.fn(() => '/p.json'),
    sendLoaded: vi.fn(),
    markMod: vi.fn(),
    ingest: vi.fn(async () => ({ runId: 1, eventCount: 2, errors: 0, kinds: ['syscall'] as ('syscall')[] })),
  }
}

describe('routePrimary', () => {
  it('mod run: reads it, sends modrun:loaded, never ingests', async () => {
    const d = deps(true)
    // Structural: the mod route may only reach these deps; any other key
    // (ingest, and so the sidecar/calibration behind it) throws.
    const allowed = new Set(['readHead', 'isModRun', 'readModRun', 'rememberedProfile', 'sendLoaded', 'markMod'])
    const strict = new Proxy(d, { get: (t, k) => { if (!allowed.has(String(k))) throw new Error('touched ' + String(k)); return (t as never)[k] } })
    const r = await routePrimary('/r/run.jsonl', strict)
    expect(d.markMod).toHaveBeenCalledWith('/r/run.jsonl')
    expect(r).toEqual({ kind: 'mod', runPath: '/r/run.jsonl' })
    expect(d.readModRun).toHaveBeenCalledWith('/r/run.jsonl', { remembered: '/p.json' })
    expect(d.sendLoaded).toHaveBeenCalledWith(payload)
    expect(d.ingest).not.toHaveBeenCalled()
  })
  it('syscall run: ingests unchanged and returns the summary', async () => {
    const d = deps(false)
    const r = await routePrimary('/r/s.jsonl', d)
    expect(r).toEqual({ runId: 1, eventCount: 2, errors: 0, kinds: ['syscall'] })
    expect(d.ingest).toHaveBeenCalledWith('/r/s.jsonl')
    expect(d.readModRun).not.toHaveBeenCalled()
    expect(d.sendLoaded).not.toHaveBeenCalled()
  })
  it('a guarded readHead refusal returns the error and does not ingest', async () => {
    const d = deps(false, new Error('inside payloads'))
    const r = await routePrimary('/x/payloads/a.jsonl', d)
    expect(r).toEqual({ error: 'inside payloads' })
    expect(d.ingest).not.toHaveBeenCalled()
  })
  it('a readModRun failure returns the error and does not ingest', async () => {
    const d = deps(true)
    d.readModRun.mockRejectedValue(new Error('too big'))
    const r = await routePrimary('/r/run.jsonl', d)
    expect(r).toEqual({ error: 'too big' })
    expect(d.ingest).not.toHaveBeenCalled()
    expect(d.sendLoaded).not.toHaveBeenCalled()
  })
})

describe('guardNonPrimary', () => {
  it('mod run: refusal text', async () => {
    const d = deps(true)
    expect(await guardNonPrimary('/r/run.jsonl', d)).toBe(MOD_RUN_REFUSAL)
    expect(MOD_RUN_REFUSAL).toBe('This is a mod run; open it with Open JSONL to see it in the Run tab')
  })
  it('syscall run: null (go ahead and ingest)', async () => {
    expect(await guardNonPrimary('/r/s.jsonl', deps(false))).toBeNull()
  })
  it('guard refusal: returns the message, never null', async () => {
    expect(await guardNonPrimary('/p', deps(false, new Error('blocked')))).toBe('blocked')
  })
})

describe('isAttackUrl', () => {
  it.each([
    ['https://attack.mitre.org/techniques/T1055/', true],
    ['https://attack.mitre.org', false], // href would add a slash: raw string must equal href
    ['https://attack.mitre.org\\@evil.com/', false],
    ['https:attack.mitre.org/x', false],
    ['https://attack.mitre.org/x\ny', false],
    ['https://attack.mitre.org/x\ty', false],
    ['https://attack.mitre.org/x y', false],
    ['\nhttps://attack.mitre.org/x', false],
    ['http://attack.mitre.org/x', false],
    ['https://attack.mitre.org.evil.com/', false],
    ['https://attack.mitre.org@evil.com/', false],
    ['https://user:pw@attack.mitre.org/x', false],
    ['https://attack.mitre.org:8443/x', false],
    ['javascript:alert(1)', false],
    ['file:///etc/passwd', false],
    ['nonsense', false],
  ])('%s -> %s', (u, ok) => { expect(isAttackUrl(u)).toBe(ok) })
  it('rejects non-strings', () => { expect(isAttackUrl(undefined as never)).toBe(false) })
})

describe('ModRunGate', () => {
  it('rejects a never-opened path and does not read it', async () => {
    const d = deps(true); const g = new ModRunGate()
    await expect(g.verify('/etc/passwd', d)).rejects.toThrow('not an open mod run')
    expect(d.readHead).not.toHaveBeenCalled()
  })
  it('rejects a path that was opened as a syscall run (never marked)', async () => {
    const d = deps(false); const g = new ModRunGate()
    await routePrimary('/r/s.jsonl', { ...d, markMod: p => g.remember(p) })
    await expect(g.verify('/r/s.jsonl', d)).rejects.toThrow('not an open mod run')
  })
  it('accepts the opened mod run, and re-sniffs it', async () => {
    const d = deps(true); const g = new ModRunGate()
    await routePrimary('/r/run.jsonl', { ...d, markMod: p => g.remember(p) })
    await expect(g.verify('/r/run.jsonl', d)).resolves.toBeUndefined()
    expect(d.readHead).toHaveBeenCalledWith('/r/run.jsonl')
    await expect(g.verify('/r/other.jsonl', d)).rejects.toThrow()
  })
  it('rejects when the file no longer sniffs as a mod run', async () => {
    const g = new ModRunGate(); g.remember('/r/run.jsonl')
    await expect(g.verify('/r/run.jsonl', deps(false))).rejects.toThrow('not an open mod run')
  })
})

describe('ingestGuarded (MCP loadByPath / loadCompareByPath)', () => {
  it('rejects a mod run with the refusal text and never ingests', async () => {
    const d = deps(true)
    await expect(ingestGuarded('/r/run.jsonl', true, d, d.ingest)).rejects.toThrow(MOD_RUN_REFUSAL)
    expect(d.ingest).not.toHaveBeenCalled()
  })
  it('ingests a non-mod run', async () => {
    const d = deps(false)
    await ingestGuarded('/r/s.jsonl', false, d, d.ingest)
    expect(d.ingest).toHaveBeenCalled()
  })
})

describe('chosen profile across reload', () => {
  const pl = (src: string) => ({ runPath: '/r/run.jsonl', profileSource: src }) as never
  it('survives a reload, and a new primary run clears it', async () => {
    const g = new ModRunGate()
    const read = vi.fn(async () => pl('chosen'))
    g.remember('/r/run.jsonl')
    await chooseProfileRun('/r/run.jsonl', '/pick.json', { gate: g, readModRun: read, rememberProfile: vi.fn() })
    await reloadRun('/r/run.jsonl', { gate: g, readModRun: read, rememberedProfile: () => '/p.json' })
    expect(read).toHaveBeenLastCalledWith('/r/run.jsonl', { remembered: '/p.json', chosen: '/pick.json' })
    g.remember('/r/other.jsonl')
    await reloadRun('/r/other.jsonl', { gate: g, readModRun: read, rememberedProfile: () => '/p.json' })
    expect(read).toHaveBeenLastCalledWith('/r/other.jsonl', { remembered: '/p.json', chosen: null })
  })
  it('remembers the pick only when it was the profile used', async () => {
    const g = new ModRunGate(); const remember = vi.fn()
    await chooseProfileRun('/r/run.jsonl', '/bad.json', { gate: g, readModRun: async () => pl('lab folder'), rememberProfile: remember })
    expect(remember).not.toHaveBeenCalled()
    expect(g.chosen).toBeNull()
    await chooseProfileRun('/r/run.jsonl', '/ok.json', { gate: g, readModRun: async () => pl('chosen'), rememberProfile: remember })
    expect(remember).toHaveBeenCalledWith('/ok.json')
  })
})

describe('modrun channels stay renderer-only', () => {
  it('index.ts sends modrun:loaded / modrun:error without the MCP mirror', () => {
    const src = readFileSync(resolve(__dirname, '../src/main/index.ts'), 'utf-8')
    expect(src).not.toMatch(/\bsend\('modrun:/)
    expect(src).toMatch(/toRenderer\('modrun:loaded'/)
    expect(src).toMatch(/toRenderer\('modrun:error'/)
  })
})
