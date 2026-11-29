// Resolves the sibling/configured Anubee repository folder and reads its
// tools/mod-view assets directly so Desktop never needs a vendored copy.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { ModViewAssets } from '../shared/mod-run-types'

export const MOD_VIEW_FILES = [
  'model.js',
  'render.js',
  'view.css',
  'templates.json',
  'never-hide.json',
  'tlds.txt',
] as const

export function isValidAnubeeDir(dir: string): boolean {
  if (!dir) return false
  const mv = join(dir, 'tools', 'mod-view')
  return MOD_VIEW_FILES.every(f => existsSync(join(mv, f)))
}

export function resolveAnubeeDir(opts: { saved?: string | null; appPath?: string } = {}): string | null {
  const candidates: string[] = []
  if (process.env.ANUBEE_DIR) candidates.push(process.env.ANUBEE_DIR)
  if (opts.saved) candidates.push(opts.saved)
  if (opts.appPath) candidates.push(resolve(opts.appPath, '..', 'Anubee'))
  candidates.push(resolve(process.cwd(), '..', 'Anubee'))
  candidates.push(resolve(__dirname, '../../../Anubee'))
  for (const c of candidates) {
    if (isValidAnubeeDir(c)) return resolve(c)
  }
  return null
}

export function readModViewAssets(anubeeDir: string): ModViewAssets {
  const mv = join(anubeeDir, 'tools', 'mod-view')
  const read = (f: string): string => readFileSync(join(mv, f), 'utf8')
  return {
    modelSource: read('model.js'),
    renderSource: read('render.js'),
    viewCss: read('view.css'),
    tlds: read('tlds.txt'),
    neverHide: read('never-hide.json'),
    templates: JSON.parse(read('templates.json')) as object,
  }
}
