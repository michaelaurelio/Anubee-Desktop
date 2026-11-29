// A mod run folder as read by the main process and handed to the Mod tab.
export type ModProfileSource = 'chosen' | 'next to the run' | 'lab folder' | 'remembered' | 'none'

export interface ModViewAssets {
  modelSource: string
  renderSource: string
  viewCss: string
  tlds: string
  neverHide: string
  templates: object
}

export interface ModViewAssetsState {
  anubeeDir: string | null
  assets: ModViewAssets | null
}

export type ModViewChooseDirResult =
  | { ok: true; anubeeDir: string; assets: ModViewAssets }
  | { ok: false; canceled?: boolean; error?: string }

export interface ModRunPayload {
  runPath: string
  records: object[]
  skippedLines: number
  marksText: string | null
  meta: object | null
  badging: { permissions: string[] } | null
  profile: object | null
  profileSource: ModProfileSource
  profilePath: string | null
  sidecarsFound: string[]
  notes: string[]
}
