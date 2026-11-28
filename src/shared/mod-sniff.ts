// Tell a mod run from a syscall/funcs run by looking only at the start of the file.
import { nodeFsLike, readPrefix } from './safe-file'

const SYSCALL_TYPES = new Set(['syscall', 'call'])

export function isModRun(headLines: string[], modTypes: readonly string[]): boolean {
  const mod = new Set(modTypes)
  let seenMod = false
  for (const line of headLines) {
    let t: unknown
    try { t = (JSON.parse(line) as { type?: unknown } | null)?.type } catch { continue }
    if (typeof t !== 'string') continue
    if (SYSCALL_TYPES.has(t)) return false
    if (mod.has(t)) seenMod = true
  }
  return seenMod
}

// Reads at most maxBytes from the start and returns at most maxLines complete
// lines (a line cut off by the byte limit is dropped). Refuses links, non-files
// and anything under a payloads folder.
export async function readHead(path: string, maxBytes = 1_048_576, maxLines = 2000): Promise<string[]> {
  const r = await readPrefix(nodeFsLike, path, maxBytes)
  if (!r.ok) throw new Error(r.why === 'blocked' ? 'refusing a path inside a payloads folder' : `cannot read the run head (${r.why})`)
  const lines = new TextDecoder('utf-8').decode(r.buf).split(/\r\n|\r|\n/)
  if (!r.eof) lines.pop()
  return lines.filter((l) => l !== '').slice(0, maxLines)
}
