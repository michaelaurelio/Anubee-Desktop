// Remembers the last noise-profile path and Anubee repository path in userData.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'mod-view.json'

interface StoredState {
  profilePath?: string
  anubeeDir?: string
}

export class ModProfileStore {
  private readonly file: string
  constructor(dir: string) { this.file = join(dir, FILE) }

  private readAll(): StoredState {
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8'))
      return v && typeof v === 'object' ? (v as StoredState) : {}
    } catch {
      return {}
    }
  }

  get(): string | null {
    const v = this.readAll().profilePath
    return typeof v === 'string' && v !== '' ? v : null
  }

  set(path: string): void {
    const cur = this.readAll()
    writeFileSync(this.file, JSON.stringify({ ...cur, profilePath: path }, null, 2))
  }

  getAnubeeDir(): string | null {
    const v = this.readAll().anubeeDir
    return typeof v === 'string' && v !== '' ? v : null
  }

  setAnubeeDir(dir: string): void {
    const cur = this.readAll()
    writeFileSync(this.file, JSON.stringify({ ...cur, anubeeDir: dir }, null, 2))
  }
}
