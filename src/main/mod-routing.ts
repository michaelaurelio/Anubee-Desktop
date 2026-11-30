// Decides, for each open path, whether a file is a mod run (Mod tab) or goes to
// the DuckDB ingest. Pure: every effect is injected.
import type { ModRunPayload } from '@shared/mod-run-types'

export const MOD_RUN_REFUSAL = 'This is a mod run; open it with Open JSONL to see it in the Mod tab'

export interface Summary { runId: number; eventCount: number; errors: number; kinds: ('syscall' | 'funcs')[] }

interface SniffDeps {
  readHead(path: string): Promise<string[]>
  isModRun(head: string[]): boolean
}
export interface PrimaryDeps extends SniffDeps {
  readModRun(path: string, opts: { remembered: string | null }): Promise<ModRunPayload>
  rememberedProfile(): string | null
  sendLoaded(p: ModRunPayload): void
  markMod(path: string): void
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
    d.markMod(path)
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

// Main only reads the mod run it routed itself; a renderer-supplied path for
// reload/chooseProfile must be that run, and must still sniff as a mod run.
export class ModRunGate {
  private current: string | null = null
  private picked: string | null = null
  // A new primary run starts without the previous run's chosen profile.
  remember(path: string): void { this.current = path; this.picked = null }
  get chosen(): string | null { return this.picked }
  setChosen(path: string): void { this.picked = path }
  async verify(path: string, d: SniffDeps): Promise<void> {
    if (this.current === null || path !== this.current) throw new Error('not an open mod run')
    let ok = false
    try { ok = d.isModRun(await d.readHead(path)) } catch { ok = false }
    if (!ok) throw new Error('not an open mod run')
  }
}

interface ProfileDeps {
  gate: ModRunGate
  readModRun(path: string, opts: { remembered?: string | null; chosen?: string | null }): Promise<ModRunPayload>
}

// Reload keeps the profile the user picked for this run.
export function reloadRun(path: string, d: ProfileDeps & { rememberedProfile(): string | null }): Promise<ModRunPayload> {
  return d.readModRun(path, { remembered: d.rememberedProfile(), chosen: d.gate.chosen })
}

// A picked profile is kept (for reload and for later runs) only if it was the
// one actually used, so an unreadable or wrong-version pick is not remembered.
export async function chooseProfileRun(
  path: string, picked: string, d: ProfileDeps & { rememberProfile(p: string): void },
): Promise<ModRunPayload> {
  const payload = await d.readModRun(path, { chosen: picked })
  if (payload.profileSource === 'chosen') { d.gate.setChosen(picked); d.rememberProfile(picked) }
  return payload
}

// Ingest entry points other than the primary open (compare, MCP loads, capture).
export async function ingestGuarded(
  path: string, broadcast: boolean, d: SniffDeps,
  ingest: (path: string, broadcast: boolean) => Promise<Summary>,
): Promise<Summary> {
  const refusal = await guardNonPrimary(path, d)
  if (refusal) throw new Error(refusal)
  return ingest(path, broadcast)
}

// Only https://attack.mitre.org. The raw string must equal the parsed href, so
// backslash, missing-slash, whitespace/control-character forms are all refused.
export function isAttackUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false
  try {
    const u = new URL(url)
    return u.href === url && u.protocol === 'https:' && u.origin === 'https://attack.mitre.org' && !u.username && !u.password
  } catch {
    return false
  }
}
