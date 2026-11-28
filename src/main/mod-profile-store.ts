// Remembers the last noise-profile path the user chose, under userData.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'mod-view.json'

export class ModProfileStore {
  private readonly file: string
  constructor(dir: string) { this.file = join(dir, FILE) }

  get(): string | null {
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8')).profilePath
      return typeof v === 'string' && v !== '' ? v : null
    } catch {
      return null
    }
  }

  set(path: string): void {
    writeFileSync(this.file, JSON.stringify({ profilePath: path }, null, 2))
  }
}
