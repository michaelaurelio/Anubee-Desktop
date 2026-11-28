import { describe, it, expect, vi } from 'vitest'
import { routePrimary, guardNonPrimary, isAttackUrl, MOD_RUN_REFUSAL } from '../src/main/mod-routing'

const payload = { runPath: '/r/run.jsonl' } as never

function deps(mod: boolean, headErr?: Error) {
  return {
    readHead: vi.fn(async () => { if (headErr) throw headErr; return ['x'] }),
    isModRun: vi.fn(() => mod),
    readModRun: vi.fn(async () => payload),
    rememberedProfile: vi.fn(() => '/p.json'),
    sendLoaded: vi.fn(),
    ingest: vi.fn(async () => ({ runId: 1, eventCount: 2, errors: 0, kinds: ['syscall'] as ('syscall')[] })),
    // must never be touched by the mod route
    sidecar: vi.fn(), calibrate: vi.fn(),
  }
}

describe('routePrimary', () => {
  it('mod run: reads it, sends modrun:loaded, never ingests', async () => {
    const d = deps(true)
    const r = await routePrimary('/r/run.jsonl', d)
    expect(r).toEqual({ kind: 'mod', runPath: '/r/run.jsonl' })
    expect(d.readModRun).toHaveBeenCalledWith('/r/run.jsonl', { remembered: '/p.json' })
    expect(d.sendLoaded).toHaveBeenCalledWith(payload)
    expect(d.ingest).not.toHaveBeenCalled()
    expect(d.sidecar).not.toHaveBeenCalled()
    expect(d.calibrate).not.toHaveBeenCalled()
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
    ['https://attack.mitre.org', true],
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
