export interface FindKeyHooks {
  onFind: () => void
  onGraphFind: () => void
  blocked: () => boolean
}

// Ctrl+F (or Cmd+F) opens table search; Ctrl+Shift+F opens graph find.
// Alt combinations are left alone.
export function wireFindKeys(h: FindKeyHooks, target: Document = document): () => void {
  const onKeyDown = (ev: KeyboardEvent): void => {
    const key = typeof ev.key === 'string' ? ev.key.toLowerCase() : ''
    const isF = ev.code === 'KeyF' || key === 'f'
    if (!isF || !(ev.ctrlKey || ev.metaKey) || ev.altKey) return
    if (h.blocked()) return
    ev.preventDefault()
    if (ev.shiftKey) h.onGraphFind()
    else h.onFind()
  }
  target.addEventListener('keydown', onKeyDown)
  return () => target.removeEventListener('keydown', onKeyDown)
}
