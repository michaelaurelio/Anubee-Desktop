// Reads one mod run folder. It opens only the files named below, each through
// a guarded handle (see safe-file.ts), and never lists a directory, so nothing
// under payloads/ is reachable:
//   the run file; beside it <run>.marks (else <name>.marks), meta.txt,
//   badging.txt, noise-profile.json; noise-profile.json in the parent and
//   grandparent folders; and the chosen / remembered profile path.
import { basename, dirname, join } from 'node:path'
import { getModViewModel } from './mod-view-model'
import { nodeFsLike, readCapped } from '../shared/safe-file'
import type { FsLike, Refusal } from '../shared/safe-file'
import type { ModRunPayload, ModProfileSource } from '../shared/mod-run-types'

export type { FsLike }

const CAP = 4 * 1024 * 1024
const RUN_CAP = 256 * 1024 * 1024
const PROFILE = 'noise-profile.json'
const MAX_DEPTH = 256

const decode = (b: Buffer): string => new TextDecoder('utf-8', { fatal: false }).decode(b) // strips a leading BOM

// String.prototype.toWellFormed (Node 20+) is newer than the tsconfig lib.
const wf = (s: string): string => (s as string & { toWellFormed(): string }).toWellFormed()

const hasLoneSurrogate = /\\u[dD][89a-fA-F]/

// Bracket nesting deeper than MAX_DEPTH (outside strings) is refused before parsing.
function tooDeep(line: string): boolean {
  let d = 0
  let inStr = false
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i)
    if (inStr) {
      if (c === 92) i++
      else if (c === 34) inStr = false
    } else if (c === 34) inStr = true
    else if (c === 91 || c === 123) { if (++d > MAX_DEPTH) return true }
    else if (c === 93 || c === 125) d--
  }
  return false
}

// Own keys only: a "__proto__" key stays an own data property, never the prototype.
function wellFormed(v: unknown): unknown {
  if (typeof v === 'string') return wf(v)
  if (Array.isArray(v)) return v.map(wellFormed)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [wf(k), wellFormed(x)]))
  return v
}

const REFUSAL: Record<Refusal, string> = {
  absent: '', link: 'is a link; not read', notfile: 'is not a regular file; not read',
  toobig: 'is over 4 MiB; not read', blocked: 'is inside a payloads folder; not read', error: 'could not be read',
}

export async function readModRun(
  runPath: string,
  opts: { remembered?: string | null; chosen?: string | null; fs?: FsLike },
): Promise<ModRunPayload> {
  const fs: FsLike = opts.fs ?? nodeFsLike
  const notes: string[] = []

  // Reads a capped file; null (plus a note when there is something to say) if unusable.
  const load = async (p: string, label: string, absentNote?: string): Promise<Buffer | null> => {
    const r = await readCapped(fs, p, CAP)
    if (r.ok) return r.buf
    if (r.why === 'absent') { if (absentNote) notes.push(absentNote) } else notes.push(`${label} ${REFUSAL[r.why]}`)
    return null
  }

  const run = await readCapped(fs, runPath, RUN_CAP)
  if (!run.ok) {
    if (run.why === 'toobig') throw new Error("This run file is larger than 256 MiB; the Mod tab can't open it yet")
    throw new Error(`The run file cannot be read (${run.why})`)
  }
  const raw = run.buf

  const records: object[] = []
  let skippedLines = 0
  for (const line of decode(raw).split(/\r\n|\r|\n/)) {
    if (line.trim() === '') continue
    try {
      if (tooDeep(line)) { skippedLines++; continue }
      let o: unknown = JSON.parse(line)
      if (o === null || typeof o !== 'object' || Array.isArray(o)) { skippedLines++; continue }
      if (hasLoneSurrogate.test(line)) o = wellFormed(o)
      records.push(o as object)
    } catch { skippedLines++ }
  }

  const dir = join(await fs.realpath(dirname(runPath)))
  const name = basename(runPath)
  const sidecarsFound: string[] = []
  const sidecar = async (file: string): Promise<string | null> => {
    const b = await load(join(dir, file), file)
    if (!b) return null
    sidecarsFound.push(file)
    return decode(b)
  }

  let marksText = await sidecar(name + '.marks')
  // Like the CLI's os.path.splitext: drop the last extension whatever it is.
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 && /[^.]/.test(name.slice(0, dot)) ? name.slice(0, dot) : name
  if (marksText === null) marksText = await sidecar(stem + '.marks')
  const metaText = await sidecar('meta.txt')
  const badgingText = await sidecar('badging.txt')

  const tryProfile = async (p: string, absentNote?: string): Promise<object | null> => {
    const b = await load(p, basename(p), absentNote)
    if (!b) return null
    try {
      const text = decode(b)
      const j: unknown = tooDeep(text) ? null : JSON.parse(text)
      if (j !== null && typeof j === 'object' && !Array.isArray(j)) {
        if ((j as { version?: unknown }).version === getModViewModel().PROFILE_VERSION) return j as object
        notes.push(`${basename(p)} has an unsupported version; skipped`)
        return null
      }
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
    meta: metaText === null ? null : getModViewModel().parseMeta(metaText),
    badging: badgingText === null ? null : getModViewModel().parseBadging(badgingText),
    profile,
    profileSource,
    profilePath,
    sidecarsFound,
    notes,
  }
}
