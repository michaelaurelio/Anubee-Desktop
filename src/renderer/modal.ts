// A single shared centered-modal overlay: dim backdrop + centered card with a
// title and close (x). Closes on x / Esc / backdrop-click. One modal at a time -
// opening a second closes the first (firing its onClose). Capture/Rules/
// Suggestions all open through this. See design s5.3.

let backdrop: HTMLDivElement | undefined
let onKey: ((e: KeyboardEvent) => void) | undefined
let closeCb: (() => void) | undefined

export function isModalOpen(): boolean {
  return backdrop !== undefined
}

export function closeModal(): void {
  if (!backdrop) return
  const cb = closeCb
  backdrop.remove(); backdrop = undefined
  if (onKey) { document.removeEventListener('keydown', onKey); onKey = undefined }
  closeCb = undefined
  cb?.()
}

interface ModalOpts {
  title: string
  render: (host: HTMLElement) => void
  width?: number
  onClose?: () => void
  // Default true. False keeps the modal open on backdrop click (Esc and x still close).
  closeOnBackdrop?: boolean
  // Extra class added to the backdrop element.
  className?: string
  // Shown after the title as span.modal-sub; written as text, never HTML.
  subtitle?: string
}

export function showModal(opts: ModalOpts): void {
  closeModal()
  closeCb = opts.onClose

  backdrop = document.createElement('div')
  backdrop.className = 'modal-backdrop'
  const extra = (opts.className ?? '').split(/\s+/).filter(Boolean)
  if (extra.length) backdrop.classList.add(...extra)
  if (opts.closeOnBackdrop !== false) {
    backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) closeModal() })
  }

  const card = document.createElement('div')
  card.className = 'modal'
  if (opts.width) card.style.width = opts.width + 'px'

  const head = document.createElement('div')
  head.className = 'modal-head'
  const title = document.createElement('span')
  title.className = 'modal-title'; title.textContent = opts.title
  const x = document.createElement('button')
  x.className = 'modal-x icon-btn'
  x.innerHTML = '<svg class="ic" viewBox="0 0 24 24"><use href="#i-x"/></svg>'
  x.onclick = () => closeModal()
  if (opts.subtitle !== undefined) {
    const sub = document.createElement('span')
    sub.className = 'modal-sub'; sub.textContent = opts.subtitle
    head.append(title, sub, x)
  } else {
    head.append(title, x)
  }

  const body = document.createElement('div')
  body.className = 'modal-body'

  card.append(head, body)
  backdrop.appendChild(card)
  document.body.appendChild(backdrop)

  opts.render(body)

  onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeModal() }
  document.addEventListener('keydown', onKey)
}
