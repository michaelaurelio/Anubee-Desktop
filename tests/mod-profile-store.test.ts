import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ModProfileStore } from '../src/main/mod-profile-store'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'anubee-mps-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('ModProfileStore', () => {
  it('returns null when nothing is stored', () => {
    expect(new ModProfileStore(dir).get()).toBeNull()
  })
  it('round-trips a path across instances', () => {
    new ModProfileStore(dir).set('/host/lab/noise-profile.json')
    expect(new ModProfileStore(dir).get()).toBe('/host/lab/noise-profile.json')
  })
  it('treats a corrupt file as nothing stored', () => {
    writeFileSync(join(dir, 'mod-view.json'), '{nope')
    expect(new ModProfileStore(dir).get()).toBeNull()
  })
})
