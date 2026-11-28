// Guarded file reads shared by the run reader and the sniff. A path is checked
// on its real location (so a symlinked parent cannot hide a payloads folder),
// opened without following a final link and without blocking (a FIFO opens
// instantly and is then refused), checked to be a regular file through the
// handle, and read through that handle with a hard byte limit.
import * as nodeFs from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export interface FileHandleLike {
  fd?: number
  stat(): Promise<{ isFile(): boolean; size: number }>
  read(buf: Buffer, off: number, len: number, pos: number): Promise<{ bytesRead: number }>
  close(): Promise<void>
}
export interface FsLike {
  realpath(p: string): Promise<string>
  open(p: string, flags: number): Promise<FileHandleLike>
  readlink?(p: string): Promise<string>
}
export const nodeFsLike: FsLike = nodeFs as unknown as FsLike

export type Refusal = 'absent' | 'link' | 'notfile' | 'toobig' | 'blocked' | 'error'
export type ReadOutcome = { ok: true; buf: Buffer; eof: boolean } | { ok: false; why: Refusal }

const FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

export const inPayloads = (p: string): boolean => p.split(/[\\/]/).some((s) => s.toLowerCase() === 'payloads')

// mode 'cap': more than max bytes -> refused as toobig. mode 'prefix': first max bytes.
async function readSafe(fs: FsLike, p: string, max: number, mode: 'cap' | 'prefix'): Promise<ReadOutcome> {
  if (inPayloads(p)) return { ok: false, why: 'blocked' }
  let real: string
  try { real = join(await fs.realpath(dirname(p)), basename(p)) } catch { return { ok: false, why: 'absent' } }
  if (inPayloads(real)) return { ok: false, why: 'blocked' }
  let fh: FileHandleLike
  try { fh = await fs.open(real, FLAGS) } catch (e) {
    const c = (e as NodeJS.ErrnoException).code
    return { ok: false, why: c === 'ENOENT' || c === 'ENOTDIR' ? 'absent' : c === 'ELOOP' ? 'link' : 'error' }
  }
  try {
    // Linux: where the handle really points, in case an ancestor was swapped for a link after realpath.
    if (process.platform === 'linux' && fh.fd !== undefined) {
      let now: string | null = null
      try { now = await (fs.readlink ?? nodeFs.readlink)(`/proc/self/fd/${fh.fd}`) } catch { /* no /proc: skip */ }
      if (now !== null && inPayloads(now)) return { ok: false, why: 'blocked' }
    }
    const st = await fh.stat()
    if (!st.isFile()) return { ok: false, why: 'notfile' }
    if (mode === 'cap' && st.size > max) return { ok: false, why: 'toobig' }
    let buf = Buffer.alloc(Math.min(st.size, max) + 1)
    let n = 0
    for (;;) {
      if (n === buf.length) {
        if (n > max || (mode === 'prefix' && n >= max)) break
        const grown = Buffer.alloc(Math.min(buf.length * 2, max + 1))
        buf.copy(grown, 0, 0, n)
        buf = grown
      }
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n)
      if (bytesRead === 0) return { ok: true, buf: buf.subarray(0, n), eof: true }
      n += bytesRead
    }
    if (mode === 'cap') return n > max ? { ok: false, why: 'toobig' } : { ok: true, buf: buf.subarray(0, n), eof: true }
    return { ok: true, buf: buf.subarray(0, Math.min(n, max)), eof: false }
  } catch {
    return { ok: false, why: 'error' }
  } finally {
    await fh.close().catch(() => undefined)
  }
}

export const readCapped = (fs: FsLike, p: string, cap: number): Promise<ReadOutcome> => readSafe(fs, p, cap, 'cap')
export const readPrefix = (fs: FsLike, p: string, max: number): Promise<ReadOutcome> => readSafe(fs, p, max, 'prefix')
