// Shapes of the Suggestions view's evidence reads (main -> renderer only; these
// are deliberately not part of the MCP command surface).
import type { RaspCategory } from './project-store'
import type { MatchStep } from './rasp-matcher'

export interface RuleCount { ruleId: string; occurrences: number }

// One suggestion row's breakdown: which rules contributed, and on which threads.
export interface MatchIndexEntry {
  target: string
  category: RaspCategory
  rules: RuleCount[]   // occurrences descending
  tids: number[]       // distinct, ascending
}

// One completed occurrence: its rule and the event behind each step, in event order.
export interface EvidenceOccurrence { occ: number; ruleId: string; steps: MatchStep[] }

export interface OccurrencePage { total: number; items: EvidenceOccurrence[] }

// Where each occurrence (its first event) sits in the run; min/max are the
// run's syscall id range, the strip's scale.
export interface EvidencePositions {
  min: number
  max: number
  points: { occ: number; eventId: number; tid: number }[]
}
