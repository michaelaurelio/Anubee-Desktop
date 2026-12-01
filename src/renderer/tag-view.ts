import { CATEGORIES, type Tag, type RaspCategory } from '@shared/project-store'
import { labelForId, type NodeKind } from '@shared/graph-shape'
import { parseFrameSymbol } from '@shared/frame-symbol'

// Compact badge of the distinct categories tagged on a target, in first-seen
// order: "[root,debugger]". Empty string when the target has no tags.
export function badgeText(tags: Tag[]): string {
  const seen: RaspCategory[] = []
  for (const t of tags) if (!seen.includes(t.category)) seen.push(t.category)
  return seen.length ? `[${seen.join(',')}]` : ''
}

// Known categories from `names`, deduped, in the fixed CATEGORIES order (root,
// debugger, emulator, integrity, hook, custom). Unknown names are dropped, so a
// stray string can never become a CSS class.
export function orderCategories(names: string[]): RaspCategory[] {
  return CATEGORIES.filter(c => names.includes(c))
}

// Header text for the Add Tag popup. A native node shows its symbol (or, for a
// module-only node, the library itself; an APK-embedded "base.apk -> inner.so"
// shows the inner .so) with the kind and the rest of the module underneath.
export function popupHeader(nodeId: string): { kind: NodeKind; title: string; subtitle: string } {
  if (!nodeId.startsWith('nat:')) {
    const { kind, label } = labelForId(nodeId)
    return { kind, title: label, subtitle: kind }
  }
  const p = parseFrameSymbol(nodeId.slice(4))
  const module = p.module ?? nodeId.slice(4)
  if (p.symbol) return { kind: 'native', title: p.symbol, subtitle: `native · ${module}` }
  const arrow = module.indexOf(' -> ')
  if (arrow >= 0) return { kind: 'native', title: module.slice(arrow + 4), subtitle: `native · ${module.slice(0, arrow)}` }
  return { kind: 'native', title: module, subtitle: 'native' }
}

// Categories already tagged on the whole node (no offset). An offset-level tag
// does not count: the popup adds whole-node tags, a different identity.
export function wholeNodeCategories(tags: Tag[]): Set<RaspCategory> {
  return new Set(tags.filter(t => !t.offset).map(t => t.category))
}

// The first category, in fixed order, not in `taken`; null when all are taken.
export function firstFreeCategory(taken: Set<RaspCategory>): RaspCategory | null {
  return CATEGORIES.find(c => !taken.has(c)) ?? null
}

// A tag row's detail text: "@ <offset>" and the note, joined with " · ".
export function tagMeta(t: Tag): string {
  return [t.offset ? `@ ${t.offset}` : '', t.note ?? ''].filter(Boolean).join(' · ')
}

// A tag row's source pill: "manual", or "heuristic" with its confidence.
export function sourceLabel(t: Tag): string {
  if (t.source === 'manual') return 'manual'
  return t.confidence === undefined ? 'heuristic' : `heuristic ${t.confidence.toFixed(2)}`
}

// Build a manual tag; drop an empty note/offset so the sidecar stays clean.
export function newManualTag(
  target: string,
  category: RaspCategory,
  offset: string | undefined,
  note: string | undefined,
  now: string,
): Tag {
  const t: Tag = { target, category, source: 'manual', createdAt: now }
  if (offset) t.offset = offset
  if (note) t.note = note
  return t
}

// Apply a change to the tag list and persist it; if the save fails, put the old
// list back and rethrow, so a failed save never leaves a tag that is shown but
// not stored (and the table/graph, which only refresh on success, stay in step).
export async function applyTagChange(
  get: () => Tag[], set: (tags: Tag[]) => void, change: (tags: Tag[]) => Tag[], persist: () => Promise<void>,
): Promise<void> {
  const prev = get()
  set(change(prev))
  try {
    await persist()
  } catch (e) {
    set(prev)
    throw e
  }
}

export interface TagEditorOpts {
  target: string
  getTags: () => Tag[]   // this target's tags, re-read on every render
  onAdd: (tag: Tag) => Promise<void>
  onRemove: (target: string, offset: string | undefined, category: RaspCategory) => Promise<void>
  onClose: () => void
  now?: () => string     // defaults to () => new Date().toISOString()
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text   // trace/user text never goes through innerHTML
  return e
}

function button(cls: string, text?: string): HTMLButtonElement {
  const b = el('button', cls, text)
  b.type = 'button'
  return b
}

function icon(id: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('class', 'ic')
  svg.setAttribute('viewBox', '0 0 24 24')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', `#${id}`)
  svg.appendChild(use)
  return svg
}

// The Add Tag popup body: header, the target's tags (each with its detail,
// source and a delete), then category pills + note + Add. It re-reads
// getTags() and redraws itself after every add/delete, so it stays open and
// current. Whole-node categories already tagged are disabled; offset-level
// tags do not block adding the same category to the whole node.
export function renderTagEditor(host: HTMLElement, opts: TagEditorOpts): void {
  const now = opts.now ?? (() => new Date().toISOString())
  const head = popupHeader(opts.target)
  let selected: RaspCategory | null = null
  let pending = false
  let note: HTMLInputElement
  let addBtn: HTMLButtonElement

  const doAdd = (): void => {
    if (pending || !selected) return
    pending = true
    addBtn.disabled = true
    opts.onAdd(newManualTag(opts.target, selected, undefined, note.value.trim(), now())).then(
      () => { pending = false; render('') },
      () => { pending = false; render(note.value) },   // the caller logs the error; keep what was typed
    )
  }

  const render = (noteText: string): void => {
    const tags = opts.getTags()
    const taken = wholeNodeCategories(tags)
    if (!selected || taken.has(selected)) selected = firstFreeCategory(taken)
    const box = el('div', 'tag-editor')

    const hd = el('div', 'te-head')
    hd.appendChild(el('span', `te-kind k-${head.kind}`))
    const text = el('div', 'te-text')
    text.title = opts.target
    text.appendChild(el('div', 'te-title', head.title))
    text.appendChild(el('div', 'te-sub', head.subtitle))
    hd.appendChild(text)
    const close = button('te-close', '×')
    close.title = 'Close'
    close.onclick = () => opts.onClose()
    hd.appendChild(close)
    box.appendChild(hd)

    if (tags.length) {
      const list = el('div', 'te-tags')
      for (const t of tags) {
        const row = el('div', 'te-row')
        row.appendChild(el('span', `cat-chip cat-${t.category}`, t.category))
        const meta = el('span', 'te-meta', tagMeta(t))
        if (meta.textContent) meta.title = meta.textContent
        row.appendChild(meta)
        row.appendChild(el('span', t.source === 'heuristic' ? 'te-src heuristic' : 'te-src', sourceLabel(t)))
        const del = button('te-del')
        del.title = 'Remove tag'
        del.appendChild(icon('i-x'))
        del.onclick = () => {
          void opts.onRemove(t.target, t.offset, t.category).catch(() => {}).then(() => render(note.value))
        }
        row.appendChild(del)
        list.appendChild(row)
      }
      box.appendChild(list)
    }

    const add = el('div', 'te-add')
    add.appendChild(el('div', 'te-label', 'Add tag'))
    const pick = el('div', 'te-pick')
    for (const c of CATEGORIES) {
      const pill = button(`te-pill cat-${c}${c === selected ? ' on' : ''}`)
      pill.dataset.cat = c
      pill.disabled = taken.has(c)
      pill.appendChild(el('span', `cat-dot cat-${c}`))
      pill.appendChild(document.createTextNode(c))
      pill.onclick = () => { selected = c; render(note.value) }
      pick.appendChild(pill)
    }
    add.appendChild(pick)
    const input = el('input', 'te-note')
    input.type = 'text'
    input.placeholder = 'Note (optional)'
    input.value = noteText
    input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); doAdd() } }
    add.appendChild(input)
    box.appendChild(add)
    note = input

    const foot = el('div', 'te-foot')
    foot.appendChild(el('span', 'te-hint', 'Enter add · Esc close'))
    addBtn = button('btn pri te-add-btn', 'Add')
    addBtn.disabled = !selected || pending
    addBtn.onclick = doAdd
    foot.appendChild(addBtn)
    box.appendChild(foot)

    host.replaceChildren(box)
    // The popup is attached to the page right after this first render.
    queueMicrotask(() => { if (input.isConnected) input.focus() })
  }

  render('')
}
