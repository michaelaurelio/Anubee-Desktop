// A mod run folder as read by the main process and handed to the Run tab.
export type ModProfileSource = 'chosen' | 'next to the run' | 'lab folder' | 'remembered' | 'none'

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
