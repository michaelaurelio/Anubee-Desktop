// Tell a mod run from a syscall/funcs run by looking only at the start of the file.
import { open } from 'node:fs/promises'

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
// lines (a line cut off by the byte limit is dropped).
export async function readHead(path: string, maxBytes = 1_048_576, maxLines = 2000): Promise<string[]> {
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.alloc(maxBytes)
    let n = 0
    while (n < maxBytes) {
      const { bytesRead } = await fh.read(buf, n, maxBytes - n, n)
      if (bytesRead === 0) break
      n += bytesRead
    }
    const atEof = n < maxBytes
    const lines = new TextDecoder('utf-8').decode(buf.subarray(0, n)).split('\n')
    if (!atEof) lines.pop()
    return lines.map((l) => l.replace(/\r$/, '')).filter((l) => l !== '').slice(0, maxLines)
  } finally {
    await fh.close()
  }
}
