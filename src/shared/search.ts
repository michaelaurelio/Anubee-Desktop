/** One matching record in the search popup. */
export interface SearchRow {
  id: number
  tid: number
  label: string
  snippet: string
  where: 'syscall' | 'fn' | 'args' | 'stack'
}

export interface SearchPage {
  total: number
  rows: SearchRow[]
}
