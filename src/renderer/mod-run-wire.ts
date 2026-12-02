// Glue between main's mod-run broadcasts and the Mod tab, kept out of main.ts
// so it can be tested.
import type { ModRunPayload } from '@shared/mod-run-types'

export type AppView = 'graph' | 'flame' | 'libs' | 'run' | 'suggest'

export function wireModRun(
  bridge: { onModRunLoaded(cb: (p: ModRunPayload) => void): void; onModRunError(cb: (message: string) => void): void },
  runView: { show(p: ModRunPayload): unknown },
  showView: (v: AppView) => void,
  toast: (message: string) => void,
): void {
  // A mod run replaces whatever view was up; a failed read of one is toasted (no trace:fail for it).
  bridge.onModRunLoaded(p => { try { runView.show(p) } finally { showView('run') } })
  bridge.onModRunError(message => toast(message))
}

// A syscall/funcs run loading from the Mod tab's own open button must not leave
// the Run view over the graph's table and panels.
export const viewAfterLoad = (current: AppView): AppView => (current === 'run' ? 'graph' : current)

// Views that hide the record table (and the filter bar): the Search popup cannot
// jump a row the user cannot see, so Ctrl+F stays out of them. Suggestions is
// full-screen and has its own filter.
export const hidesTable = (v: AppView): boolean => v === 'libs' || v === 'run' || v === 'suggest'

// The detail panel belongs to the table's workspace: an open panel stays hidden
// in a view that hides the table, and returns with it, since leaving the view
// was not a close.
export const sideShown = (open: boolean, v: AppView): boolean => open && !hidesTable(v)
