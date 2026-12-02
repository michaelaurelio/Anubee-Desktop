// The Suggestions view's keyboard map. Pure: the view decides what each action
// does and when keys are live (view active, no modal open).
export type KeyAction =
  | 'next' | 'prev' | 'recNext' | 'recPrev' | 'confirm' | 'reject' | 'undo'
  | 'toggleBatch' | 'filter' | 'openGraph' | 'escape'

const PLAIN: Record<string, KeyAction> = {
  j: 'next', k: 'prev', ArrowDown: 'recNext', ArrowUp: 'recPrev',
  c: 'confirm', r: 'reject', u: 'undo', x: 'toggleBatch', f: 'filter', Escape: 'escape',
}

// Typing in a field (the popup's rule search, any input) must type, not act.
function isTextTarget(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return false
  if (t.closest('input, textarea, select')) return true
  for (let n: Element | null = t; n; n = n.parentElement) {
    if (n instanceof HTMLElement && (n.isContentEditable || n.contentEditable === 'true')) return true
  }
  return false
}

export function keyAction(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'target'>): KeyAction | null {
  if (isTextTarget(e.target)) return null
  if (e.altKey) return null
  if (e.ctrlKey || e.metaKey) return e.key === 'Enter' ? 'openGraph' : null
  return PLAIN[e.key] ?? null
}
