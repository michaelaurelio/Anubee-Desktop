// Loads Anubee's tools/mod-view/model.js from the resolved Anubee repository
// folder so the same file serves the browser view and main.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveAnubeeDir } from './anubee-dir'

export interface ModViewModel {
  MOD_TYPES: string[]
  PROFILE_VERSION: number
  parseMeta(text: string): object
  parseBadging(text: string): { permissions: string[] }
}

let cachedDir: string | null = null
let cachedModel: ModViewModel | null = null

export function getModViewModel(explicitDir?: string | null): ModViewModel {
  const dir = explicitDir ?? resolveAnubeeDir()
  if (!dir) {
    throw new Error('Anubee folder not found. Select your Anubee repository folder (containing tools/mod-view/) in the Mod tab.')
  }
  if (cachedModel && cachedDir === dir) return cachedModel
  const modelSource = readFileSync(join(dir, 'tools', 'mod-view', 'model.js'), 'utf8')
  const holder: { exports: unknown } = { exports: {} }
  new Function('module', modelSource)(holder)
  cachedDir = dir
  cachedModel = holder.exports as ModViewModel
  return cachedModel
}
