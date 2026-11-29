import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { MOD_VIEW_FILES, isValidAnubeeDir, readModViewAssets, resolveAnubeeDir } from '../src/main/anubee-dir'
import { ModProfileStore } from '../src/main/mod-profile-store'

describe('anubee-dir resolver', () => {
  let tmp: string
  const origEnv = process.env.ANUBEE_DIR

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'anubee-dir-'))
    delete process.env.ANUBEE_DIR
  })
  afterEach(() => {
    if (origEnv === undefined) delete process.env.ANUBEE_DIR
    else process.env.ANUBEE_DIR = origEnv
    rmSync(tmp, { recursive: true, force: true })
  })

  it('validates a directory only when all tools/mod-view files exist', () => {
    expect(isValidAnubeeDir(tmp)).toBe(false)
    const mv = join(tmp, 'tools', 'mod-view')
    mkdirSync(mv, { recursive: true })
    for (const f of MOD_VIEW_FILES) writeFileSync(join(mv, f), f === 'templates.json' ? '{}' : 'x')
    expect(isValidAnubeeDir(tmp)).toBe(true)
  })

  it('prefers ANUBEE_DIR env var over saved path and reads assets', () => {
    const mv = join(tmp, 'tools', 'mod-view')
    mkdirSync(mv, { recursive: true })
    for (const f of MOD_VIEW_FILES) writeFileSync(join(mv, f), f === 'templates.json' ? '{"a":1}' : `content:${f}`)
    process.env.ANUBEE_DIR = tmp
    expect(resolveAnubeeDir({ saved: '/nonexistent' })).toBe(resolve(tmp))
    const assets = readModViewAssets(tmp)
    expect(assets.modelSource).toBe('content:model.js')
    expect(assets.templates).toEqual({ a: 1 })
  })

  it('persists anubeeDir alongside profilePath in ModProfileStore', () => {
    const store = new ModProfileStore(tmp)
    expect(store.getAnubeeDir()).toBeNull()
    store.set('/p/noise.json')
    store.setAnubeeDir('/r/Anubee')
    expect(store.get()).toBe('/p/noise.json')
    expect(store.getAnubeeDir()).toBe('/r/Anubee')
  })
})
