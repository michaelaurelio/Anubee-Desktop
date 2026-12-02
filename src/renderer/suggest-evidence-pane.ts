// Building blocks of the Suggestions view's evidence pane: the timing strip's
// tick layout and one occurrence's record rows. Every event-derived string is
// set through textContent, never parsed as markup.
import type { SyscallEvent } from '@shared/events'
import type { RaspCategory } from '@shared/project-store'
import type { Rule } from '@shared/rasp-heuristics'
import type { EvidenceOccurrence, EvidencePositions } from '@shared/suggest-evidence'
import { explainStep } from '@shared/rasp-explain'

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export interface Tick {
  frac: number          // 0..1 along the strip
  index: number         // first occurrence (point index) in this tick
  more: number          // further occurrences folded into the same pixel
}

// One tick per occurrence at its first event's position in the run; once there
// are more occurrences than pixels, one tick per pixel bucket (its first point).
export function stripTicks(pos: EvidencePositions, width: number): Tick[] {
  const span = pos.max - pos.min
  const frac = (id: number): number => (span <= 0 ? 0.5 : Math.min(1, Math.max(0, (id - pos.min) / span)))
  const px = Math.max(1, Math.floor(width))
  if (pos.points.length <= px) return pos.points.map((p, i) => ({ frac: frac(p.eventId), index: i, more: 0 }))
  const out: Tick[] = []
  let lastBucket = -1
  pos.points.forEach((p, i) => {
    const f = frac(p.eventId)
    const b = Math.min(px - 1, Math.floor(f * px))
    if (b === lastBucket) { out[out.length - 1].more++; return }
    lastBucket = b
    out.push({ frac: (b + 0.5) / px, index: i, more: 0 })
  })
  return out
}

// Linux errno names for the values syscalls commonly fail with.
const ERRNO: Record<number, string> = {
  1: 'EPERM', 2: 'ENOENT', 3: 'ESRCH', 4: 'EINTR', 5: 'EIO', 6: 'ENXIO', 9: 'EBADF', 10: 'ECHILD', 11: 'EAGAIN',
  12: 'ENOMEM', 13: 'EACCES', 14: 'EFAULT', 16: 'EBUSY', 17: 'EEXIST', 19: 'ENODEV', 20: 'ENOTDIR', 21: 'EISDIR',
  22: 'EINVAL', 24: 'EMFILE', 25: 'ENOTTY', 28: 'ENOSPC', 30: 'EROFS', 36: 'ENAMETOOLONG', 38: 'ENOSYS',
  40: 'ELOOP', 61: 'ENODATA', 95: 'EOPNOTSUPP', 98: 'EADDRINUSE', 101: 'ENETUNREACH', 110: 'ETIMEDOUT', 111: 'ECONNREFUSED',
}

export function retvalText(rv: number | null | undefined): { text: string; ok: boolean } {
  if (rv === null || rv === undefined) return { text: '', ok: true }
  if (rv >= 0) return { text: String(rv), ok: true }
  const name = ERRNO[-rv]
  return { text: name ? `${rv} ${name}` : String(rv), ok: false }
}

// `value` with its [start, end) span wrapped in <mark>, as text nodes only.
export function highlighted(value: string, span?: [number, number]): DocumentFragment {
  const f = document.createDocumentFragment()
  if (!span || span[0] >= span[1]) { f.appendChild(document.createTextNode(value)); return f }
  const [a, b] = span
  if (a > 0) f.appendChild(document.createTextNode(value.slice(0, a)))
  f.appendChild(el('mark', undefined, value.slice(a, b)))
  if (b < value.length) f.appendChild(document.createTextNode(value.slice(b)))
  return f
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

export function tickTitle(eventId: number, n: number, tid: number, more: number): string {
  return `#${eventId} · occurrence ${n} · tid ${tid}${more > 0 ? ` (+${more} more)` : ''}`
}

export function tickEl(t: Tick, category: RaspCategory, title: string, cur: boolean): HTMLElement {
  const e = el('span', `sx-tick cat-${category}${cur ? ' cur' : ''}`)
  e.style.left = `${t.frac * 100}%`
  e.title = title
  e.dataset.index = String(t.index)
  return e
}

// One occurrence: a header, then a row per step with the gap between steps.
// `n` is its 1-based number in the list. Rows carry data-occ / data-event so the
// view can mark the selected record.
export function occurrenceEl(
  o: EvidenceOccurrence, n: number, rule: Rule | undefined, events: Map<number, SyscallEvent>,
): HTMLElement {
  const box = el('div', 'sx-occ')
  box.dataset.occ = String(o.occ)
  const tids = [...new Set(o.steps.map(s => s.tid))].join(', ')
  box.appendChild(el('div', 'sx-occ-head', `occurrence ${n} · ${o.ruleId} · tid ${tids}`))
  const steps = rule?.steps.length ?? 0
  o.steps.forEach((st, i) => {
    if (i > 0 && st.gap !== null) box.appendChild(el('div', 'sx-gap', `↓ ${plural(st.gap, 'rule-relevant event')}`))
    const row = el('div', 'sx-rec')
    row.dataset.occ = String(o.occ)
    row.dataset.event = String(st.eventId)
    row.appendChild(el('span', 'sx-step', steps > 1 ? `${st.step + 1}/${steps}` : steps === 1 ? '1' : String(st.step + 1)))
    row.appendChild(el('span', 'sx-id', `#${st.eventId}`))
    row.appendChild(el('span', 'sx-tid', String(st.tid)))
    const e = events.get(st.eventId)
    if (!e) {
      row.appendChild(el('span', 'sx-sc', ''))
      row.appendChild(el('span', 'sx-val sx-missing', '(record not found)'))
      row.appendChild(el('span', 'sx-rv', ''))
    } else {
      row.appendChild(el('span', 'sx-sc', e.syscall))
      const val = el('span', 'sx-val')
      const ruleStep = rule?.steps[st.step]
      const x = ruleStep ? explainStep(ruleStep, e) : null
      if (x?.value !== undefined) {
        val.appendChild(highlighted(x.value, x.span))
        val.title = x.value
      }
      row.appendChild(val)
      const rv = retvalText(e.retval)
      row.appendChild(el('span', `sx-rv ${rv.ok ? 'ok' : 'err'}`, rv.text))
    }
    box.appendChild(row)
  })
  return box
}
