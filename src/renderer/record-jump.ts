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
  canSelect?: () => boolean // false => the jump may no longer touch the table (popup closed, table hidden)
}

// Moves the main table to the page holding record `id` and selects it. Resolves
// true only when the row was selected, false on a miss, null when dropped because
// canSelect() turned false (no miss to report). A newer jump supersedes an older
// one at every await, so rapid jumps end on the last one.
export function makeRecordJump(d: JumpDeps): (id: number) => Promise<boolean | null> {
  const epoch = makeEpoch()
  const allowed = (): boolean => d.canSelect?.() ?? true
  return async (id: number): Promise<boolean | null> => {
    const token = epoch.bump()
    try {
      const pos = await d.position(id)
      if (!epoch.isCurrent(token)) return false
      if (!allowed()) return null
      if (!pos) return false
      const target = pageOffsetFor(pos, d.total(), d.pageSize)
      if (target !== d.offset()) {
        await d.goTo(target)
        if (!epoch.isCurrent(token)) return false
        if (!allowed()) return null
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
