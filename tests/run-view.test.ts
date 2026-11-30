// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRunView, type RunViewApi } from '../src/renderer/run-view'
import { readModViewAssets, resolveAnubeeDir } from '../src/main/anubee-dir'
import type { ModRunPayload } from '../src/shared/mod-run-types'

const ASSETS = readModViewAssets(resolveAnubeeDir()!)

const FX = resolve(resolveAnubeeDir()!, 'tools/mod-view/testdata')
const text = (n: string): string => readFileSync(resolve(FX, n), 'utf-8')
const jsonl = (n: string): object[] => text(n).split('\n').filter(l => l.trim()).map(l => JSON.parse(l))

function payload(over: Partial<ModRunPayload> = {}): ModRunPayload {
  return {
    runPath: '/runs/one/run.jsonl', records: jsonl('sample-run.jsonl'), skippedLines: 0,
    marksText: text('sample-run.marks'), meta: JSON.parse(text('meta-basic.expected.json')),
    badging: JSON.parse(text('badging-basic.expected.json')), profile: JSON.parse(text('profile.json')),
    profileSource: 'next to the run', profilePath: '/runs/one/profile.json',
    sidecarsFound: ['meta.txt', 'badging.txt', 'marks'], notes: [], ...over,
  }
}

function api(over: Partial<RunViewApi> = {}): RunViewApi {
  return {
    chooseProfile: vi.fn(async () => null), reload: vi.fn(async () => payload()),
    copy: vi.fn(async () => {}), openExternal: vi.fn(async () => {}), open: vi.fn(), onError: vi.fn(), ...over,
  }
}

function make(over: Partial<RunViewApi> = {}) {
  document.body.innerHTML = ''
  const host = document.createElement('div')
  document.body.appendChild(host)
  const a = api(over)
  const view = createRunView(host, a, ASSETS)
  const shadowOf = (): ShadowRoot => host.querySelector('.run-panel')!.shadowRoot!
  return { host, a, view, shadowOf }
}
const flush = (): Promise<void> => new Promise(r => setTimeout(r, 0))

describe('run view header', () => {
  beforeEach(() => { document.head.innerHTML = '' })

  it('shows the run file name, profile path and source, and the sidecars found', () => {
    const { host, view } = make()
    view.show(payload())
    const t = host.querySelector('.run-hdr')!.textContent!
    expect(t).toContain('run.jsonl')
    expect(t).toContain('Profile: /runs/one/profile.json · next to the run')
    expect(t).toContain('Found: meta.txt, badging.txt, marks')
  })

  it.each(['chosen', 'next to the run', 'lab folder', 'remembered'] as const)('shows the %s source', src => {
    const { host, view } = make()
    view.show(payload({ profileSource: src, profilePath: '/p.json' }))
    expect(host.querySelector('.run-hdr')!.textContent).toContain(`Profile: /p.json · ${src}`)
  })

  it('says none with no profile, and shows skipped lines and notes only when present', () => {
    const { host, view } = make()
    view.show(payload({ profile: null, profileSource: 'none', profilePath: null, notes: ['a note'], skippedLines: 3 }))
    const t = host.querySelector('.run-hdr')!.textContent!
    expect(t).toContain('Profile: none')
    expect(t).not.toContain('none · none')
    expect(t).toContain('3 lines skipped')
    expect(t).toContain('a note')
    view.show(payload())
    expect(host.querySelector('.run-hdr')!.textContent).not.toContain('skipped')
  })

  it('Change profile calls chooseProfile with the run path and re-renders the returned payload', async () => {
    const next = payload({ runPath: '/runs/one/run.jsonl', profileSource: 'chosen', profilePath: '/picked.json' })
    const { host, a, view } = make({ chooseProfile: vi.fn(async () => next) })
    view.show(payload())
    ;(host.querySelector('[data-act="profile"]') as HTMLElement).click()
    await flush()
    expect(a.chooseProfile).toHaveBeenCalledWith('/runs/one/run.jsonl')
    expect(host.querySelector('.run-hdr')!.textContent).toContain('/picked.json · chosen')
  })

  it('a cancelled profile dialog (null) leaves the view as it was', async () => {
    const { host, view } = make()
    view.show(payload())
    ;(host.querySelector('[data-act="profile"]') as HTMLElement).click()
    await flush()
    expect(host.querySelector('.run-hdr')!.textContent).toContain('next to the run')
  })

  it('Reload calls reload with the run path and re-renders', async () => {
    const { host, a, view } = make({ reload: vi.fn(async () => payload({ skippedLines: 9 })) })
    view.show(payload())
    ;(host.querySelector('[data-act="reload"]') as HTMLElement).click()
    await flush()
    expect(a.reload).toHaveBeenCalledWith('/runs/one/run.jsonl')
    expect(host.querySelector('.run-hdr')!.textContent).toContain('9 lines skipped')
  })

  it.each(['profile', 'reload'])('a refused %s reaches onError and keeps the view', async act => {
    const { host, a, view } = make({ chooseProfile: vi.fn(async () => { throw new Error('not an open mod run') }), reload: vi.fn(async () => { throw new Error('not an open mod run') }) })
    view.show(payload())
    ;(host.querySelector(`[data-act="${act}"]`) as HTMLElement).click()
    await flush()
    expect(a.onError).toHaveBeenCalledWith('not an open mod run')
    expect(host.querySelector('.run-hdr')!.textContent).toContain('run.jsonl')
  })

  it.each(['profile', 'reload'])('a %s answer that arrives after another run was shown is dropped', async act => {
    let resolve!: (p: ModRunPayload) => void
    const late = new Promise<ModRunPayload>(r => { resolve = r })
    const { host, view } = make({ chooseProfile: vi.fn(() => late), reload: vi.fn(() => late) })
    view.show(payload({ runPath: '/runs/old/run.jsonl' }))
    ;(host.querySelector(`[data-act="${act}"]`) as HTMLElement).click()
    view.show(payload({ runPath: '/runs/new/run.jsonl' }))
    resolve(payload({ runPath: '/runs/old/run.jsonl', skippedLines: 7 }))
    await flush()
    const t = host.querySelector('.run-hdr')!.textContent!
    expect(t).toContain('run.jsonl')
    expect(t).not.toContain('7 lines skipped')
    expect(host.querySelector('.run-hdr strong')!.textContent).toBe('run.jsonl')
    expect(host.querySelector('.run-hdr')!.textContent).not.toContain('skipped')
  })

  it('Open another run calls open', () => {
    const { host, a, view } = make()
    view.show(payload())
    ;(host.querySelector('[data-act="open"]') as HTMLElement).click()
    expect(a.open).toHaveBeenCalled()
  })
})

describe('run view empty state', () => {
  it('shows the prompt and an Open a mod run button before any run, and again after clear', () => {
    const { host, a, view } = make()
    expect(host.querySelector('.run-empty')!.textContent).toContain('Open a mod run to see what the sample did.')
    ;(host.querySelector('.run-empty button') as HTMLElement).click()
    expect(a.open).toHaveBeenCalledTimes(1)
    view.show(payload())
    expect(host.querySelector('.run-empty')!.hasAttribute('hidden')).toBe(true)
    view.clear()
    expect(host.querySelector('.run-empty')!.hasAttribute('hidden')).toBe(false)
    expect(host.querySelector('.run-panel')!.shadowRoot!.querySelector('.stage')).toBeNull()
  })
})

describe('run view panel', () => {
  it('attaches one open shadow root, with the view css as a style element', () => {
    const { view, shadowOf, host } = make()
    view.show(payload())
    const root = shadowOf()
    expect(root.mode).toBe('open')
    expect(root.querySelectorAll('style')).toHaveLength(1)
    expect(root.querySelector('style')!.textContent).toContain('.stage')
    expect(host.querySelector('.run-hdr')!.contains(root.host)).toBe(false)
  })

  it('a second payload replaces the first: same shadow root, new content, one style', () => {
    const { view, shadowOf } = make()
    view.show(payload())
    const root = shadowOf()
    const first = root.querySelector('h1')!.textContent
    view.show(payload({ records: jsonl('fork-helper.jsonl'), marksText: null, profile: null, meta: null, badging: null }))
    expect(shadowOf()).toBe(root)
    expect(root.querySelectorAll('style')).toHaveLength(1)
    expect(root.querySelectorAll('.stage')).toHaveLength(1)
    expect(root.querySelector('h1')!.textContent).not.toBe(first)
  })

  it('a no-profile payload shows the view\'s own notice', () => {
    const { view, shadowOf } = make()
    view.show(payload({ profile: null, profileSource: 'none', profilePath: null }))
    const warns = [...shadowOf().querySelectorAll('.warn')].map(w => w.textContent)
    expect(warns.length).toBeGreaterThan(0)
  })

  it('brackets only the dots the TLD list requires (the list is wired in)', () => {
    const recs = [
      { type: 'perm_change', package: 'com.example.sample', ts_ns: 1, pid: 1, name: 'x', action: 'baseline' },
      { type: 'net', ts_ns: 2, pid: 1, event: 'connect', host: 'api.app.example.com', port: 443, host_source: 'http', ip: '203.0.113.5' },
    ]
    const { view, shadowOf } = make()
    view.show(payload({ records: recs, marksText: null, profile: null }))
    const html = shadowOf().innerHTML
    expect(html).toContain('api[.]app.example[.]com')
    expect(html).not.toContain('api[.]app[.]example')
  })
})

describe('run view interaction', () => {
  it('Copy click calls api.copy with the IOC value', async () => {
    const { a, view, shadowOf } = make()
    view.show(payload())
    const btn = shadowOf().querySelector('.cp:not(.raw)') as HTMLElement
    expect(btn).not.toBeNull()
    btn.click()
    await flush()
    expect(a.copy).toHaveBeenCalledWith(btn.getAttribute('data-copy'))
  })

  it('an ATT&CK link opens externally and the click is default-prevented', () => {
    const { a, view, shadowOf } = make()
    view.show(payload())
    const link = shadowOf().querySelector('a[href^="https://attack.mitre.org/"]') as HTMLElement
    expect(link).not.toBeNull()
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true })
    link.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(a.openExternal).toHaveBeenCalledWith(link.getAttribute('href'))
  })

  it('a non-ATT&CK anchor is not forwarded', () => {
    const { a, view, shadowOf } = make()
    view.show(payload())
    const root = shadowOf()
    const el = document.createElement('a'); el.setAttribute('href', 'https://evil.example/'); root.appendChild(el)
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(a.openExternal).not.toHaveBeenCalled()
  })

  it('the Evidence toggle works inside the shadow root', () => {
    const { view, shadowOf } = make()
    view.show(payload())
    const b = shadowOf().querySelector('.evb') as HTMLElement
    expect(b).not.toBeNull()
    const panel = shadowOf().getElementById(b.getAttribute('aria-controls')!)!
    expect(panel.hidden).toBe(true)
    b.click()
    expect(b.getAttribute('aria-expanded')).toBe('true')
    expect(panel.hidden).toBe(false)
    b.click()
    expect(panel.hidden).toBe(true)
  })

  it('a click after a second show still works exactly once (listener not stacked)', async () => {
    const { a, view, shadowOf } = make()
    view.show(payload()); view.show(payload())
    ;(shadowOf().querySelector('.cp:not(.raw)') as HTMLElement).click()
    await flush()
    expect(a.copy).toHaveBeenCalledTimes(1)
  })
})

describe('run view glance links', () => {
  it('a glance link scrolls to its target inside the shadow root and leaves location.hash alone', () => {
    const { view, shadowOf } = make()
    view.show(payload())
    const root = shadowOf()
    const link = root.querySelector('.glance a[href^="#e"]') as HTMLElement
    expect(link).not.toBeNull()
    const target = root.getElementById(link.getAttribute('href')!.slice(1))!
    expect(target).not.toBeNull()
    const scroll = vi.fn(); target.scrollIntoView = scroll
    const before = location.hash
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true })
    link.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(location.hash).toBe(before)
  })
})

describe('run view theme', () => {
  it('inherits Desktop tokens, so the theme toggle restyles it live', () => {
    document.head.innerHTML = `<style>
      :root[data-theme="dark"] { --panel: #16151a; --text: #e7e3d9; }
      :root[data-theme="light"] { --panel: #fbfaf6; --text: #201e1b; }</style>`
    document.documentElement.setAttribute('data-theme', 'dark')
    const { view, shadowOf } = make()
    view.show(payload())
    // jsdom resolves inherited custom properties down to the shadow host but not
    // into the root; the browser then inherits them into the cards from there.
    const host = shadowOf().host
    const tok = (): string => getComputedStyle(host).getPropertyValue('--panel').trim()
    expect(tok()).toBe('#16151a')
    document.documentElement.setAttribute('data-theme', 'light')
    expect(tok()).toBe('#fbfaf6')
  })

  it('the view css puts no concrete colour tokens on :host', () => {
    const { view, shadowOf } = make()
    view.show(payload())
    const css = shadowOf().querySelector('style')!.textContent!
    const hostRule = css.split('\n').find(l => l.startsWith(':host'))!
    expect(hostRule).toBeDefined()
    expect(hostRule).not.toMatch(/--(surface|panel|text|border)\s*:\s*#/)
  })
})

describe('run view error boundary', () => {
  const bad: Array<[string, object]> = [
    ['execve with a string argv', { type: 'execve', argv: 'curl x' }],
    ['net with a numeric dest', { type: 'net', dest: 5 }],
    ['file_access with a numeric path', { type: 'file_access', path: 5 }],
  ]
  const withBad = (r: object): ModRunPayload => payload({ records: [...jsonl('sample-run.jsonl'), r] })

  it.each(bad)('show() of %s reports a plain error and shows it in the panel', (_n, rec) => {
    const { host, a, view, shadowOf } = make()
    expect(() => view.show(withBad(rec))).not.toThrow()
    expect(a.onError).toHaveBeenCalledTimes(1)
    expect((a.onError as any).mock.calls[0][0]).toMatch(/^This run couldn't be shown: /)
    expect(shadowOf().textContent).toContain("This run couldn't be shown")
    expect(host.querySelector('.run-hdr')!.textContent).toContain('run.jsonl')
  })

  it.each(bad)('Reload answering with %s reports the error instead of throwing', async (_n, rec) => {
    const { host, a, view } = make({ reload: vi.fn(async () => withBad(rec)) })
    view.show(payload())
    ;(host.querySelector('[data-act="reload"]') as HTMLElement).click()
    await flush()
    expect((a.onError as any).mock.calls[0][0]).toMatch(/^This run couldn't be shown: /)
  })

  it('a good run shown after a failed one renders normally', () => {
    const { view, shadowOf } = make()
    view.show(withBad(bad[0][1]))
    view.show(payload())
    expect(shadowOf().querySelector('.stage')).not.toBeNull()
    expect(shadowOf().textContent).not.toContain("couldn't be shown")
  })

  it('shows a root check even when the profile lists it as noise (never-hide list is wired in)', () => {
    const recs = [
      { type: 'perm_change', package: 'com.example.sample', ts_ns: 1, pid: 1, name: 'x', action: 'baseline' },
      { type: 'execve', ts_ns: 2, pid: 1, filename: '/system/bin/which', argv: ['which', 'su'] },
      { type: 'execve', ts_ns: 3, pid: 1, filename: '/system/bin/toybox', argv: ['toybox', 'noisy'] },
    ]
    const profile = { version: 1, apps: ['a'], min_apps: 1, keys: { 'exec\twhich su': 99, 'exec\ttoybox noisy': 99 }, name: 'lab base' }
    const { view, shadowOf } = make()
    view.show(payload({ records: recs, marksText: null, profile }))
    const t = shadowOf().textContent ?? ''
    expect(t).toContain('which su')
    expect(t).not.toContain('toybox noisy')
    expect(t).toContain('noise profile lab base')
  })
})
