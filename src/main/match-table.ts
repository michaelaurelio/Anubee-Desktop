import { createHash } from 'node:crypto'
import type { Rule } from '@shared/rasp-heuristics'

// One row per step of a completed occurrence. `occ` is unique within a run and
// numbers occurrences in completion order, which is what fixes row order and
// the rationale join of suggest(). `gap` is the count of rule-relevant
// key-local events since the occurrence's previous step (NULL for its first).
export const CREATE_MATCH_TABLE =
  `CREATE TABLE IF NOT EXISTS rasp_match(
     run_id INTEGER, rule_id VARCHAR, target VARCHAR, category VARCHAR,
     occ BIGINT, step INTEGER, event_id BIGINT, tid INTEGER, gap INTEGER)`

// Which rule set a run's rows were built with. The caller passes the enabled
// effective rules in resolved order: matching depends on which rules share a
// correlation stream, so any change at all (including order) means a rebuild.
export function rulesFingerprint(rules: Rule[]): string {
  return createHash('sha256').update(JSON.stringify(rules)).digest('hex')
}

function lit(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

// CTE `kept(rule_id, target, category)`: the (rule, target) groups of a run
// that reach their rule's minOccurrences floor. Applying the floor here, at read
// time, is what lets the build stream rows without holding hits. A rule not in
// `rules` keeps nothing. `runId` must already be a safe integer.
export function keptGroupsCte(runId: number, rules: Rule[]): string {
  if (rules.length === 0) {
    return `kept AS (SELECT NULL::VARCHAR AS rule_id, NULL::VARCHAR AS target, NULL::VARCHAR AS category WHERE false)`
  }
  const floors = rules.map(r => `(${lit(r.id)}, ${Math.max(1, Math.trunc(Number(r.minOccurrences) || 1))})`).join(', ')
  return `kept AS (
    SELECT m.rule_id, m.target, m.category
    FROM rasp_match m JOIN (VALUES ${floors}) AS f(rule_id, floor) ON m.rule_id = f.rule_id
    WHERE m.run_id = ${runId}
    GROUP BY m.rule_id, m.target, m.category, f.floor
    HAVING count(DISTINCT m.occ) >= f.floor)`
}
