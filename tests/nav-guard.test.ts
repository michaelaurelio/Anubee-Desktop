import { describe, it, expect } from 'vitest'
import { installNavGuard, isAllowedNavigation } from '../src/main/nav-guard'

function fake() {
  const handlers: Record<string, (e: { preventDefault(): void }, url: string) => void> = {}
  let open: (() => { action: string }) | null = null
  return {
    wc: {
      setWindowOpenHandler: (f: () => { action: string }) => { open = f },
      on: (ev: string, f: (e: { preventDefault(): void }, url: string) => void) => { handlers[ev] = f },
    },
    nav(ev: string, url: string): boolean {
      let prevented = false
      handlers[ev]({ preventDefault: () => { prevented = true } }, url)
      return prevented
    },
    open: () => open!(),
  }
}

describe('installNavGuard', () => {
  const APP = 'file:///opt/app/out/renderer/index.html'
  it('denies window.open', () => {
    const f = fake(); installNavGuard(f.wc as never, APP)
    expect(f.open()).toEqual({ action: 'deny' })
  })
  it('blocks an external navigation, allows the app URL and hash-only changes', () => {
    const f = fake(); installNavGuard(f.wc as never, APP)
    expect(f.nav('will-navigate', 'https://attack.mitre.org/x')).toBe(true)
    expect(f.nav('will-navigate', 'file:///etc/passwd')).toBe(true)
    expect(f.nav('will-navigate', APP)).toBe(false)
    expect(f.nav('will-navigate', APP + '#tab')).toBe(false)
  })
  it('blocks subframe navigation to non-app URLs', () => {
    const f = fake(); installNavGuard(f.wc as never, APP)
    expect(f.nav('will-frame-navigate', 'https://evil.example/')).toBe(true)
    expect(f.nav('will-frame-navigate', APP)).toBe(false)
  })
  it('guards redirects too', () => {
    const f = fake(); installNavGuard(f.wc as never, APP)
    expect(f.nav('will-redirect', 'https://evil.example/')).toBe(true)
  })
})

describe('isAllowedNavigation', () => {
  it('dev url: same origin and path only', () => {
    const dev = 'http://localhost:5173/'
    expect(isAllowedNavigation('http://localhost:5173/', dev)).toBe(true)
    expect(isAllowedNavigation('http://localhost:5173/#x', dev)).toBe(true)
    expect(isAllowedNavigation('http://localhost:5173.evil.com/', dev)).toBe(false)
    expect(isAllowedNavigation('http://localhost:5174/', dev)).toBe(false)
    expect(isAllowedNavigation('http://localhost:5173/other', dev)).toBe(false)
  })
  it('file app URL: other page, query/hash on another path, UNC host, drive case', () => {
    const app = 'file:///C:/app/out/renderer/index.html'
    expect(isAllowedNavigation('file:///other/index.html', app)).toBe(false)
    expect(isAllowedNavigation('file:///other/index.html?x=1#y', app)).toBe(false)
    expect(isAllowedNavigation('file://evil/C:/app/out/renderer/index.html', app)).toBe(false)
    expect(isAllowedNavigation('file:///c:/app/out/renderer/index.html', app)).toBe(false)
    expect(isAllowedNavigation(app + '?x=1#y', app)).toBe(true)
  })
  it('rejects garbage', () => {
    expect(isAllowedNavigation('not a url', 'file:///a/index.html')).toBe(false)
  })
})
