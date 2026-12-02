import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Loading a fixture in the app and tagging, confirming or rejecting rewrites its
// sidecar with the machine's absolute run path. Fail before that gets committed.
const DIR = resolve(__dirname, 'fixtures')
const LOCAL_PATH = /(^|["'\s])(\/home\/|\/Users\/|\/mnt\/[a-z]\/|\/root\/|[A-Za-z]:\\)/

describe('tracked fixture sidecars', () => {
  it('carry no local absolute paths', () => {
    const sidecars = readdirSync(DIR).filter(f => f.endsWith('.json'))
    expect(sidecars.length).toBeGreaterThan(0)
    for (const f of sidecars) {
      const text = readFileSync(resolve(DIR, f), 'utf-8')
      expect(LOCAL_PATH.test(text), `${f} holds a local absolute path`).toBe(false)
    }
  })
})
