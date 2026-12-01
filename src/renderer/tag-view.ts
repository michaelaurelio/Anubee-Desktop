import { CATEGORIES as ALL_CATEGORIES, type Tag, type RaspCategory } from '@shared/project-store'
import { labelForId, type NodeKind } from '@shared/graph-shape'
import { parseFrameSymbol } from '@shared/frame-symbol'

const CATEGORIES: RaspCategory[] = ['root', 'debugger', 'emulator', 'integrity', 'hook', 'custom']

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
  return ALL_CATEGORIES.filter(c => names.includes(c))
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
  return ALL_CATEGORIES.find(c => !taken.has(c)) ?? null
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

// Render the tag editor for a target into a host element. `current` is the
// target's existing tags; `onSave`/`onRemove` persist and refresh. `offset` is
// the optional block refinement chosen from a backtrace frame (undefined = the
// whole node). DOM side-effect, not unit-tested.
export function renderTagEditor(
  host: HTMLElement,
  target: string,
  offset: string | undefined,
  current: Tag[],
  onSave: (tag: Tag) => void,
  onRemove: (target: string, offset: string | undefined, category: RaspCategory) => void,
): void {
  const box = document.createElement('div')
  box.className = 'tag-editor'

  const label = document.createElement('div')
  label.className = 'tag-editor-title'
  label.textContent = offset ? `Tag ${target} @ ${offset}` : `Tag ${target}`
  box.appendChild(label)

  const controls = document.createElement('div')
  controls.className = 'tag-editor-controls'

  const select = document.createElement('select')
  for (const c of CATEGORIES) {
    const opt = document.createElement('option')
    opt.value = c
    opt.textContent = c
    select.appendChild(opt)
  }
  controls.appendChild(select)

  const note = document.createElement('input')
  note.type = 'text'
  note.placeholder = 'note (optional)'
  controls.appendChild(note)

  const save = document.createElement('button')
  save.textContent = 'Save tag'
  save.onclick = () =>
    onSave(newManualTag(target, select.value as RaspCategory, offset, note.value, new Date().toISOString()))
  controls.appendChild(save)

  box.appendChild(controls)

  if (current.length) {
    const existing = document.createElement('div')
    existing.className = 'tag-existing'
    for (const t of current) {
      const row = document.createElement('div')
      row.textContent = `${badgeText([t])}${t.offset ? ' @ ' + t.offset : ''}${t.note ? ' - ' + t.note : ''} (${t.source})`
      const del = document.createElement('button')
      del.textContent = 'x'
      del.style.marginLeft = '6px'
      del.onclick = () => onRemove(t.target, t.offset, t.category)
      row.appendChild(del)
      existing.appendChild(row)
    }
    box.appendChild(existing)
  }

  host.appendChild(box)
}
