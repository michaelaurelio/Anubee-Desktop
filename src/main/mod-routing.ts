// Decides, for each open path, whether a file is a mod run (Run tab) or goes to
// the DuckDB ingest. Pure: every effect is injected.
import type { ModRunPayload } from '@shared/mod-run-types'

export const MOD_RUN_REFUSAL = 'This is a mod run; open it with Open JSONL to see it in the Run tab'

export interface Summary { runId: number; eventCount: number; errors: number; kinds: ('syscall' | 'funcs')[] }

interface SniffDeps {
  readHead(path: string): Promise<string[]>
  isModRun(head: string[]): boolean
}
export interface PrimaryDeps extends SniffDeps {
  readModRun(path: string, opts: { remembered: string | null }): Promise<ModRunPayload>
  rememberedProfile(): string | null
  sendLoaded(p: ModRunPayload): void
  ingest(path: string): Promise<Summary>
}

export type PrimaryResult = Summary | { kind: 'mod'; runPath: string } | { error: string }

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// Primary open. A guarded refusal (readHead/readModRun throwing) is returned as
// an error and never falls through to ingesting the same file.
export async function routePrimary(path: string, d: PrimaryDeps): Promise<PrimaryResult> {
  let mod: boolean
  try { mod = d.isModRun(await d.readHead(path)) } catch (e) { return { error: msg(e) } }
  if (!mod) return d.ingest(path)
  try {
    const payload = await d.readModRun(path, { remembered: d.rememberedProfile() })
    d.sendLoaded(payload)
    return { kind: 'mod', runPath: path }
  } catch (e) {
    return { error: msg(e) }
  }
}

// Compare / project / capture opens never ingest a mod run. Returns the refusal
// text, or null when the file may go on to the ingest.
export async function guardNonPrimary(path: string, d: SniffDeps): Promise<string | null> {
  try {
    return d.isModRun(await d.readHead(path)) ? MOD_RUN_REFUSAL : null
  } catch (e) {
    return msg(e)
  }
}

// Only https://attack.mitre.org (default port, no credentials).
export function isAttackUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && u.origin === 'https://attack.mitre.org' && !u.username && !u.password
  } catch {
    return false
  }
}
