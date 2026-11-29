import { MAX_SEARCH_LEN } from '@shared/filter'

// Literal (indexOf) matching only - never a RegExp from user text. The needle is
// normalised like the SQL side: trimmed, then capped.
const norm = (needle: string): string => needle.trim().slice(0, MAX_SEARCH_LEN)

// Cut `text` to `max` chars, keeping `before` chars ahead of the first match and
// marking each cut side with an ellipsis. Unchanged when it fits or has no match.
export function trimAround(text: string, needle: string, caseSensitive: boolean, before = 24, max = 120): string {
  if (text.length <= max) return text
  const n = norm(needle)
  if (!n) return text
  const at = (caseSensitive ? text : text.toLowerCase()).indexOf(caseSensitive ? n : n.toLowerCase())
  if (at < 0) return text
  const start = Math.max(0, Math.min(at - before, text.length - max))
  const end = Math.min(text.length, start + max)
  return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

// Replace el's content with `text`, wrapping every literal occurrence of `needle`
// in <mark>. Text nodes only, so trace text can never become markup. Returns the
// number of matches.
export function writeHighlighted(el: HTMLElement, text: string, needle: string, caseSensitive: boolean): number {
  el.textContent = ''
  const n = norm(needle)
  const hay = caseSensitive ? text : text.toLowerCase()
  const pat = caseSensitive ? n : n.toLowerCase()
  let count = 0
  let pos = 0
  if (pat) {
    for (let at = hay.indexOf(pat); at >= 0; at = hay.indexOf(pat, pos)) {
      if (at > pos) el.append(text.slice(pos, at))
      const m = document.createElement('mark')
      m.textContent = text.slice(at, at + pat.length)
      el.append(m)
      pos = at + pat.length
      count++
    }
  }
  if (pos < text.length) el.append(text.slice(pos))
  return count
}
