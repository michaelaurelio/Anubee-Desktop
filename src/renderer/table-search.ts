import { MAX_SEARCH_LEN, type Search } from '@shared/filter'

// Owns the Ctrl+F bar floating over the record table and the header chip. The
// applied search lives here; main.ts supplies hooks (apply / canOpen / onOpen).
export const SEARCH_DEBOUNCE_MS = 250

export interface TableSearchHooks {
  apply: (s: Search | undefined) => void
  canOpen: () => boolean
  onOpen: () => void
}

let hooks: TableSearchHooks | null = null
let search: Search | undefined
let timer: ReturnType<typeof setTimeout> | null = null
let caseSensitive = false
let wiring: AbortController | null = null

const el = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null

function cancelPending(): void {
  if (timer !== null) clearTimeout(timer)
  timer = null
}

// Same normalization as the SQL side: trim, cap, blank means no search.
function typed(): Search | undefined {
  const text = (el<HTMLInputElement>('tsearch-input')?.value ?? '').trim().slice(0, MAX_SEARCH_LEN)
  return text ? { text, caseSensitive } : undefined
}

function renderChip(): void {
  const chip = el('tsearch-chip')
  const text = el('tsearch-chip-text')
  if (text) text.textContent = search ? search.text : ''
  chip?.classList.toggle('hidden', !search)
}

function applyNow(): void {
  cancelPending()
  search = typed()
  renderChip()
  hooks?.apply(search ? { ...search } : undefined)
}

export function activeSearch(): Search | undefined {
  return search ? { ...search } : undefined
}

// Hides the bar and keeps the search. Text typed within the pause is applied
// first, so closing never drops input.
export function hideTableSearch(): void {
  if (timer !== null) applyNow()
  el('tsearch')?.classList.add('hidden')
}

export function openTableSearch(): void {
  if (!hooks || !hooks.canOpen()) return
  const bar = el('tsearch')
  const input = el<HTMLInputElement>('tsearch-input')
  if (!bar || !input) return
  hooks.onOpen()
  bar.classList.remove('hidden')
  if (search) input.value = search.text
  input.focus()
  input.select()
}

// Drop the search and hide the bar, telling the hook.
export function clearTableSearch(): void {
  resetState()
  hooks?.apply(undefined)
}

// Drop the search and hide the bar without applying (run load).
export function resetTableSearch(): void {
  resetState()
}

function resetState(): void {
  cancelPending()
  search = undefined
  caseSensitive = false
  const input = el<HTMLInputElement>('tsearch-input')
  if (input) input.value = ''
  el('tsearch-case')?.setAttribute('aria-pressed', 'false')
  const count = el('tsearch-count')
  if (count) count.textContent = ''
  el('tsearch')?.classList.add('hidden')
  renderChip()
}

export function setTableSearchCount(n: number | undefined): void {
  const count = el('tsearch-count')
  if (count) count.textContent = n === undefined ? '' : n + ' rows'
}

export function wireTableSearch(h: TableSearchHooks): void {
  wiring?.abort()
  wiring = new AbortController()
  const { signal } = wiring
  hooks = h
  resetState()
  const input = el<HTMLInputElement>('tsearch-input')
  input?.addEventListener('input', () => {
    cancelPending()
    timer = setTimeout(applyNow, SEARCH_DEBOUNCE_MS)
  }, { signal })
  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      applyNow()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      hideTableSearch()
    }
  }, { signal })
  el('tsearch-case')?.addEventListener('click', () => {
    caseSensitive = !caseSensitive
    el('tsearch-case')?.setAttribute('aria-pressed', String(caseSensitive))
    applyNow()
  }, { signal })
  el('tsearch-close')?.addEventListener('click', clearTableSearch, { signal })
  el('tsearch-chip-x')?.addEventListener('click', clearTableSearch, { signal })
  el('tsearch-chip-text')?.addEventListener('click', openTableSearch, { signal })
}
