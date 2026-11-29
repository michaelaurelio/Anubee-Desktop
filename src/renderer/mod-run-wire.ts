// Glue between main's mod-run broadcasts and the Run tab, kept out of main.ts
// so it can be tested.
import type { ModRunPayload } from '@shared/mod-run-types'

export type AppView = 'graph' | 'flame' | 'libs' | 'run'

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

// A syscall/funcs run loading from the Run tab's own open button must not leave
// the Run view over the graph's table and panels.
export const viewAfterLoad = (current: AppView): AppView => (current === 'run' ? 'graph' : current)

// Views that hide the record table (and the filter bar): the Search popup cannot
// jump a row the user cannot see, so Ctrl+F stays out of them.
export const hidesTable = (v: AppView): boolean => v === 'libs' || v === 'run'
