import type { TableRow } from '../shared/table'
import { pageOffsetFor } from './table-pager'
import { makeEpoch } from './selection-epoch'

export interface JumpDeps {
  position: (id: number) => Promise<number> // 1-based, 0 = absent (filter bound by caller)
  total: () => number // tableTotal
  offset: () => number // current tableOffset
  pageSize: number // TABLE_PAGE
  goTo: (offset: number) => Promise<void> // set tableOffset and re-render the page
  rows: () => TableRow[] // rows currently rendered
  select: (row: TableRow, pageIndex: number) => void // selectRow + highlight + flash
}

// Moves the main table to the page holding record `id` and selects it. Resolves
// true only when the row was selected. A newer jump supersedes an older one at
// every await, so rapid jumps end on the last one.
export function makeRecordJump(d: JumpDeps): (id: number) => Promise<boolean> {
  const epoch = makeEpoch()
  return async (id: number): Promise<boolean> => {
    const token = epoch.bump()
    try {
      const pos = await d.position(id)
      if (!epoch.isCurrent(token) || !pos) return false
      const target = pageOffsetFor(pos, d.total(), d.pageSize)
      if (target !== d.offset()) {
        await d.goTo(target)
        if (!epoch.isCurrent(token)) return false
      }
      const rows = d.rows()
      const idx = rows.findIndex((r) => r.id === id)
      if (idx < 0) return false
      d.select(rows[idx], idx)
      return true
    } catch {
      return false
    }
  }
}
