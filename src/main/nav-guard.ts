// Keeps the app window on the app page: no new windows, no navigation away.
interface GuardTarget {
  setWindowOpenHandler(h: () => { action: 'deny' }): void
  on(ev: 'will-navigate' | 'will-redirect' | 'will-frame-navigate', h: (e: { preventDefault(): void; url?: string }, url?: string) => void): unknown
}

// Same page = same protocol, host and path; the query and hash may differ.
// (A file: URL has an opaque origin, so protocol+host+path is compared.)
export function isAllowedNavigation(target: string, allowedUrl: string): boolean {
  try {
    const t = new URL(target)
    const a = new URL(allowedUrl)
    return t.protocol === a.protocol && t.host === a.host && t.pathname === a.pathname
  } catch {
    return false
  }
}

export function installNavGuard(wc: GuardTarget, allowedUrl: string): void {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  const guard = (e: { preventDefault(): void; url?: string }, url?: string): void => {
    if (!isAllowedNavigation(url ?? e.url ?? '', allowedUrl)) e.preventDefault()
  }
  wc.on('will-navigate', guard)
  wc.on('will-redirect', guard)
  wc.on('will-frame-navigate', guard) // subframes too
}
