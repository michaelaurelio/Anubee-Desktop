// Reads one mod run folder. It opens only the files named below, each after an
// lstat, and never lists a directory, so nothing under payloads/ is reachable:
//   the run file; beside it <run>.marks (else <name>.marks), meta.txt,
//   badging.txt, noise-profile.json; noise-profile.json in the parent and
//   grandparent folders; and the chosen / remembered profile path.
import * as nodeFs from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { modViewModel } from './mod-view-model'
import type { ModRunPayload, ModProfileSource } from '../shared/mod-run-types'

export interface FsLike {
  lstat(p: string): Promise<{ isFile(): boolean; isSymbolicLink(): boolean; size: number }>
  readFile(p: string): Promise<Buffer>
}

const CAP = 4 * 1024 * 1024
const PROFILE = 'noise-profile.json'

const decode = (b: Buffer): string => new TextDecoder('utf-8', { fatal: false }).decode(b) // strips a leading BOM

// String.prototype.toWellFormed (Node 20+) is newer than the tsconfig lib.
const wf = (s: string): string => (s as string & { toWellFormed(): string }).toWellFormed()

const hasLoneSurrogate = /\\u[dD][89a-fA-F]/

function wellFormed(v: unknown): unknown {
  if (typeof v === 'string') return wf(v)
  if (Array.isArray(v)) return v.map(wellFormed)
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) o[wf(k)] = wellFormed(x)
    return o
  }
  return v
}

export async function readModRun(
  runPath: string,
  opts: { remembered?: string | null; chosen?: string | null; fs?: FsLike },
): Promise<ModRunPayload> {
  const fs: FsLike = opts.fs ?? nodeFs
  const notes: string[] = []
  const guard = (p: string): void => {
    if (p.split(/[\\/]/).includes('payloads')) throw new Error('refusing a path inside a payloads folder')
  }

  // Reads a file after lstat; null (plus a note when there is something to say) if unusable.
  const load = async (p: string, label: string, absentNote?: string, cap?: number): Promise<Buffer | null> => {
    guard(p)
    let st
    try { st = await fs.lstat(p) } catch {
      if (absentNote) notes.push(absentNote)
      return null
    }
    if (st.isSymbolicLink()) { notes.push(`${label} is a link; not read`); return null }
    if (!st.isFile()) { notes.push(`${label} is not a regular file; not read`); return null }
    if (cap !== undefined && st.size > cap) { notes.push(`${label} is over 4 MiB; not read`); return null }
    try { return await fs.readFile(p) } catch {
      notes.push(`${label} could not be read`)
      return null
    }
  }

  guard(runPath)
  const st = await fs.lstat(runPath)
  if (st.isSymbolicLink() || !st.isFile()) throw new Error('the run is not a regular file')
  const raw = await fs.readFile(runPath)

  const records: object[] = []
  let skippedLines = 0
  for (const line of decode(raw).split('\n')) {
    if (line.trim() === '') continue
    try {
      let o: unknown = JSON.parse(line)
      if (o === null || typeof o !== 'object' || Array.isArray(o)) { skippedLines++; continue }
      if (hasLoneSurrogate.test(line)) o = wellFormed(o)
      records.push(o as object)
    } catch { skippedLines++ }
  }

  const dir = dirname(runPath)
  const name = basename(runPath)
  const sidecarsFound: string[] = []
  const sidecar = async (file: string): Promise<string | null> => {
    const b = await load(join(dir, file), file, undefined, CAP)
    if (!b) return null
    sidecarsFound.push(file)
    return decode(b)
  }

  let marksText = await sidecar(name + '.marks')
  if (marksText === null) marksText = await sidecar(name.replace(/\.jsonl$/, '') + '.marks')
  const metaText = await sidecar('meta.txt')
  const badgingText = await sidecar('badging.txt')

  const tryProfile = async (p: string, absentNote?: string): Promise<object | null> => {
    const b = await load(p, basename(p), absentNote, CAP)
    if (!b) return null
    try {
      const j: unknown = JSON.parse(decode(b))
      if (j !== null && typeof j === 'object' && !Array.isArray(j)) return j as object
    } catch { /* fall through to the note */ }
    notes.push(`${basename(p)} is not valid JSON; skipped`)
    return null
  }

  let profile: object | null = null
  let profileSource: ModProfileSource = 'none'
  let profilePath: string | null = null
  const steps: Array<[ModProfileSource, string | null | undefined, string?]> = [
    ['chosen', opts.chosen, 'The chosen noise profile was not found'],
    ['next to the run', join(dir, PROFILE)],
    ['lab folder', join(dirname(dir), PROFILE)],
    ['lab folder', join(dirname(dirname(dir)), PROFILE)],
    ['remembered', opts.remembered, 'The remembered noise profile was not found'],
  ]
  for (const [src, p, absent] of steps) {
    if (!p) continue
    const j = await tryProfile(p, absent)
    if (j) { profile = j; profileSource = src; profilePath = p; break }
  }

  return {
    runPath,
    records,
    skippedLines,
    marksText,
    meta: metaText === null ? null : modViewModel.parseMeta(metaText),
    badging: badgingText === null ? null : modViewModel.parseBadging(badgingText),
    profile,
    profileSource,
    profilePath,
    sidecarsFound,
    notes,
  }
}
