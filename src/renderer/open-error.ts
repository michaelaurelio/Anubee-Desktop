// Surfacing for open paths that fail without going through main's trace:fail
// broadcast: a refused mod run or guarded file comes back as `{error}` (run and
// project open), or as a rejection (compare, which never broadcasts).

// Toasts a returned `{error}` message; true when it did.
export function reportOpenError(result: unknown, toast: (message: string) => void): boolean {
  const e = (result as { error?: unknown } | null | undefined)?.error
  if (typeof e !== 'string' || !e) return false
  toast(e)
  return true
}

// Runs an open that may return `{error}` or reject; both reach the toast. A
// rejection resolves undefined so the caller can simply skip its success path.
export async function guardOpen<T>(fn: () => Promise<T>, toast: (message: string) => void): Promise<T | undefined> {
  try {
    const r = await fn()
    reportOpenError(r, toast)
    return r
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e))
    return undefined
  }
}
