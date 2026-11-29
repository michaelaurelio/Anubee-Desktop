export interface FindKeyHooks {
  onFind: () => void
  onGraphFind: () => void
  blocked: () => boolean
}

// Ctrl+F (or Cmd+F) opens the search popup; Ctrl+Shift+F opens graph find.
// Alt combinations are left alone.
export function wireFindKeys(h: FindKeyHooks, target: Document = document): () => void {
  const onKeyDown = (ev: KeyboardEvent): void => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return
    const key = typeof ev.key === 'string' ? ev.key : ''
    // A typed Latin letter decides on its own (Dvorak Ctrl+U sits on the KeyF
    // position). Non-Latin layouts and missing keys fall back to the physical key.
    const isF = /^[a-z]$/i.test(key) ? key.toLowerCase() === 'f' : ev.code === 'KeyF'
    if (!isF) return
    if (h.blocked()) return
    ev.preventDefault()
    if (ev.shiftKey) h.onGraphFind()
    else h.onFind()
  }
  target.addEventListener('keydown', onKeyDown)
  return () => target.removeEventListener('keydown', onKeyDown)
}
