import { describe, it, expect } from 'vitest'
import { aggregate, type RawHit } from '../src/shared/rasp-heuristics'

const hit = (over: Partial<RawHit> = {}): RawHit => ({
  ruleId: 'r', target: 'nat:libsentinel.so!scan', category: 'hook',
  confidence: 0.9, rationale: 'maps scan', ...over,
})

describe('aggregate', () => {
  it('keeps categories on one target apart', () => {
    const out = aggregate([hit(), hit({ category: 'root', confidence: 0.85, rationale: 'su path' })])
    expect(out).toHaveLength(2)
    expect(out.map(s => s.category).sort()).toEqual(['hook', 'root'])
  })

  it('folds hits into one row per (target, category) with no offsets', () => {
    const out = aggregate([hit(), hit(), hit({ category: 'root', confidence: 0.85, rationale: 'su path' })])
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual({ target: 'nat:libsentinel.so!scan', category: 'hook',
      confidence: 0.9, rationale: 'maps scan', occurrences: 2 })
    expect(out[0]).not.toHaveProperty('offsets')
  })
})
