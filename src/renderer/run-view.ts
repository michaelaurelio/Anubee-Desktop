// Run tab: a mod run shown through the vendored Anubee view, in a shadow root.
// Desktop's header sits outside the root and states only where the run and its
// profile came from; every word inside the root comes from the vendored view.
import modelSource from './mod-view/model.js?raw'
import renderSource from './mod-view/render.js?raw'
import viewCss from './mod-view/view.css?raw'
import tlds from './mod-view/tlds.txt?raw'
import neverHide from './mod-view/never-hide.json?raw'
import templates from './mod-view/templates.json'
import type { ModRunPayload } from '@shared/mod-run-types'

interface ModView {
  inferPackage(records: object[]): string | null
  findings(records: object[], profile: object, pkg: string | null): { hidden: unknown }
  buildView(input: object): object
  renderView(view: object): string
  wireView(root: ParentNode, opts: { copy?: (text: string) => Promise<void>; openLink?: (url: string) => void }): void
}

// The two vendored scripts are plain globals-and-module.exports files; run them
// once against a private `window` so nothing leaks onto the page.
function loadView(): ModView {
  const fake: { AnubeeModView?: ModView } = {}
  new Function('window', `${modelSource}\nwindow.AnubeeModView = AnubeeModView;\n${renderSource}`)(fake)
  return fake.AnubeeModView as ModView
}
const V = loadView()

export interface RunViewApi {
  chooseProfile(runPath: string): Promise<ModRunPayload | null>
  reload(runPath: string): Promise<ModRunPayload>
  copy(text: string): Promise<void>
  openExternal(url: string): Promise<void>
  open(): void
  onError(message: string): void
}

export interface RunViewHandle {
  show(payload: ModRunPayload): boolean
  clear(): void
}

// Input as Anubee's build_html embeds it (plus the TLD and never-hide lists, which the page
// build inlines separately and a bundled app has to hand in).
export function buildInput(p: ModRunPayload): object {
  const records = p.records
  const profile = p.profile ?? {}
  const pkg = V.inferPackage(records)
  return {
    records, pkg, marksText: p.marksText, profile, templates,
    meta: p.meta, badging: p.badging, staticApk: null,
    hidden: V.findings(records, profile, pkg).hidden, tlds, neverHide,
  }
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() || p

function button(act: string, label: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.className = 'btn'; b.dataset.act = act; b.textContent = label
  return b
}
function row(...parts: (string | HTMLElement)[]): HTMLElement {
  const d = document.createElement('div'); d.className = 'run-row'
  d.append(...parts)
  return d
}

export function createRunView(host: HTMLElement, api: RunViewApi): RunViewHandle {
  host.classList.add('run-view')
  const empty = document.createElement('div'); empty.className = 'run-empty'
  const msg = document.createElement('div'); msg.textContent = 'Open a mod run to see what the sample did.'
  const openBtn = button('open', 'Open a mod run'); openBtn.classList.add('pri')
  openBtn.onclick = () => api.open()
  empty.append(msg, openBtn)
  const hdr = document.createElement('div'); hdr.className = 'run-hdr'
  const panel = document.createElement('div'); panel.className = 'run-panel'
  host.replaceChildren(empty, hdr, panel)

  const shadow = panel.attachShadow({ mode: 'open' })
  const style = document.createElement('style'); style.textContent = viewCss
  shadow.appendChild(style)
  V.wireView(shadow, { copy: t => api.copy(t), openLink: u => { void api.openExternal(u).catch(() => {}) } })
  // The glance's #eN links point inside the shadow root, where the page's own
  // fragment navigation cannot reach them.
  shadow.addEventListener('click', ev => {
    const t = ev.target as Element | null
    const a = t?.closest?.('a[href^="#"]')
    if (!a) return
    ev.preventDefault()
    shadow.getElementById((a.getAttribute('href') as string).slice(1))?.scrollIntoView()
  })
  // Bumped by every show/clear; an answer to Reload or Change profile that was
  // asked before the latest one is stale and dropped.
  let epoch = 0
  const fail = (e: unknown): void => api.onError(e instanceof Error ? e.message : String(e))

  function drawHeader(p: ModRunPayload): void {
    const profile = document.createElement('span')
    profile.textContent = p.profilePath === null && p.profileSource === 'none' ? 'Profile: none' : `Profile: ${p.profilePath ?? 'none'} · ${p.profileSource}`
    const found = document.createElement('span')
    found.textContent = `Found: ${p.sidecarsFound.length ? p.sidecarsFound.join(', ') : 'none'}`
    const sep = (): HTMLSpanElement => { const s = document.createElement('span'); s.className = 'run-sep'; s.textContent = '·'; return s }
    const actions = document.createElement('div'); actions.className = 'run-actions'
    const change = button('profile', 'Change profile…')
    const reload = button('reload', 'Reload')
    const another = button('open', 'Open another run…')
    actions.append(change, reload, another)
    const name = document.createElement('strong'); name.textContent = baseName(p.runPath)
    const lines: HTMLElement[] = [
      row(name, sep(), profile, sep(), found, actions),
    ]
    if (p.skippedLines > 0) { const r = row(`${p.skippedLines} lines skipped`); r.classList.add('run-notes'); lines.push(r) }
    for (const n of p.notes) { const r = row(n); r.classList.add('run-notes'); lines.push(r) }
    hdr.replaceChildren(...lines)
    const apply = (e: number) => (n: ModRunPayload | null): void => { if (n && e === epoch) render(n) }
    change.onclick = () => { void api.chooseProfile(p.runPath).then(apply(epoch), fail) }
    reload.onclick = () => { void api.reload(p.runPath).then(apply(epoch), fail) }
    another.onclick = () => api.open()
  }

  function show(p: ModRunPayload): boolean {
    epoch++
    return render(p)
  }

  // The shared model throws on wrong-typed record fields; that must reach the
  // user as a message, never escape into an IPC listener or a promise.
  function render(p: ModRunPayload): boolean {
    empty.hidden = true; hdr.hidden = false; panel.hidden = false
    drawHeader(p)
    for (const n of [...shadow.childNodes]) if (n !== style) n.remove()
    try {
      const t = document.createElement('template')
      t.innerHTML = V.renderView(V.buildView(buildInput(p)))
      shadow.append(t.content)
      return true
    } catch (e) {
      const message = `This run couldn't be shown: ${e instanceof Error ? e.message : String(e)}`
      const d = document.createElement('div'); d.className = 'run-error'; d.textContent = message
      shadow.append(d)
      api.onError(message)
      return false
    }
  }

  function clear(): void {
    epoch++
    for (const n of [...shadow.childNodes]) if (n !== style) n.remove()
    hdr.replaceChildren()
    empty.hidden = false; hdr.hidden = true; panel.hidden = true
  }

  clear()
  return { show, clear }
}
