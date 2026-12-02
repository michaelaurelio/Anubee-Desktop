import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { TOOLS } from '../src/tools.js'

const COMMANDS = [
  'graph.runs', 'graph.coverage', 'graph.table', 'graph.count', 'graph.search', 'graph.position', 'graph.eventById', 'graph.recordChain',
  'graph.nodeEvents', 'graph.nodeEventCount', 'graph.slice', 'graph.stackRollup', 'graph.nodeOffsets',
  'graph.highlightSets', 'graph.diffTable', 'graph.diffSlice', 'rasp.suggest', 'rasp.rules.get', 'tags.load',
  'tags.orphans', 'suggest.dismissed.get', 'nativelib.table', 'backtraces', 'view.get',
  'run.loadByPath', 'run.loadCompareByPath', 'tags.save', 'suggest.dismissed.save', 'suggest.confirm',
  'suggest.reject', 'rasp.rules.save', 'rasp.rules.preview', 'findings.export',
  'capture.preflight', 'capture.start', 'capture.stop', 'nativelib.startLive', 'nativelib.stopLive',
  'nativelib.verify', 'nativelib.dumpLib', 'nativelib.exportArtifact',
]

describe('search input', () => {
  it('list_events and count_events take no search', () => {
    for (const n of ['list_events', 'count_events']) expect(TOOLS.find(t => t.name === n)!.inputSchema).not.toHaveProperty('search')
  })
  it('search_events forwards search, filter and page; requires search; caps limit and text', () => {
    const t = TOOLS.find(x => x.name === 'search_events')!
    expect(t.command).toBe('graph.search')
    expect(t.mapArgs({ search: { text: 'x', scope: 'args' }, filter: { tid: 1 }, runId: 2 }))
      .toEqual({ search: { text: 'x', scope: 'args' }, filter: { tid: 1 }, page: { limit: 100, offset: 0 }, runId: 2 })
    const schema = z.object(t.inputSchema)
    expect(schema.safeParse({}).success).toBe(false)
    expect(schema.safeParse({ search: { text: 'a'.repeat(1024) } }).success).toBe(true)
    expect(schema.safeParse({ search: { text: 'a'.repeat(1025) } }).success).toBe(false)
    expect(schema.safeParse({ search: { text: 'x' }, limit: 500 }).success).toBe(true)
    expect(schema.safeParse({ search: { text: 'x' }, limit: 501 }).success).toBe(false)
    expect(schema.safeParse({ search: { text: 'x', scope: 'bogus' } }).success).toBe(false)
  })
  it('node_events caps limit at 500', () => {
    const schema = z.object(TOOLS.find(x => x.name === 'node_events')!.inputSchema)
    expect(schema.safeParse({ nodeId: 'sys:openat', limit: 500 }).success).toBe(true)
    expect(schema.safeParse({ nodeId: 'sys:openat', limit: 501 }).success).toBe(false)
  })
  it('stack_rollup caps maxChains at 5000', () => {
    const schema = z.object(TOOLS.find(x => x.name === 'stack_rollup')!.inputSchema)
    expect(schema.safeParse({ maxChains: 5000 }).success).toBe(true)
    expect(schema.safeParse({ maxChains: 5001 }).success).toBe(false)
  })
  it('list_events caps limit at 500', () => {
    const schema = z.object(TOOLS.find(x => x.name === 'list_events')!.inputSchema)
    expect(schema.safeParse({ limit: 500 }).success).toBe(true)
    expect(schema.safeParse({ limit: 501 }).success).toBe(false)
  })
  it('table_position maps to graph.position', () => {
    const t = TOOLS.find(x => x.name === 'table_position')!
    expect(t.command).toBe('graph.position')
    expect(t.mapArgs({ id: 7 })).toEqual({ filter: {}, id: 7, runId: undefined })
    expect(z.object(t.inputSchema).safeParse({ id: 1.5 }).success).toBe(false)
  })
})

describe('TOOLS', () => {
  it('maps onto exactly the authoritative command set, once each', () => {
    expect(TOOLS.map((t) => t.command).sort()).toEqual([...COMMANDS].sort())
  })
  it('has unique tool names and descriptions', () => {
    const names = TOOLS.map((t) => t.name)
    expect(new Set(names).size).toBe(names.length)
    for (const t of TOOLS) expect(t.description.length).toBeGreaterThan(10)
  })
  it('device tools state they prompt on the device', () => {
    for (const t of TOOLS.filter((x) => x.command.startsWith('capture.') || x.command.startsWith('nativelib.') && x.command !== 'nativelib.table'))
      expect(t.description.toLowerCase()).toContain('confirmation on the device')
  })
  it('names no tool query or count (ambiguous between filter and search)', () => {
    const names = new Set(TOOLS.map((t) => t.name))
    expect(names.has('query')).toBe(false)
    expect(names.has('count')).toBe(false)
  })
  it('describes filter and search as distinct inputs', () => {
    // What agents see: the JSON schema the MCP server publishes.
    const js = z.toJSONSchema(z.object(TOOLS.find(t => t.name === 'search_events')!.inputSchema)) as
      { properties: Record<string, { description?: string }> }
    expect(js.properties.filter.description).toMatch(/^Filter\b/)
    expect(js.properties.filter.description).toMatch(/graph/)
    expect(js.properties.search.description).toMatch(/^Search\b/)
    expect(js.properties.search.description).toMatch(/popup/)
  })
  it('has the key tool names', () => {
    const names = new Set(TOOLS.map((t) => t.name))
    for (const n of ['list_events', 'count_events', 'confirm_suggestion', 'backtraces', 'start_capture', 'get_view']) expect(names.has(n)).toBe(true)
  })
  it('forwards args through a mock call', async () => {
    const calls: { command: string; args: unknown }[] = []
    const fakeCall = async (command: string, args: unknown) => (calls.push({ command, args }), {})
    const run = (name: string, input: Record<string, unknown>) => {
      const t = TOOLS.find((x) => x.name === name)!
      return fakeCall(t.command, t.mapArgs(input))
    }
    await run('list_events', { filter: { syscall: 'openat' }, runId: 2 })
    await run('confirm_suggestion', { suggestion: { target: 'sys:openat', category: 'x' } })
    await run('backtraces', { id: 7 })
    expect(calls[0]).toEqual({ command: 'graph.table', args: { filter: { syscall: 'openat' }, page: { limit: 100, offset: 0 }, runId: 2 } })
    expect(calls[1].command).toBe('suggest.confirm')
    expect(calls[1].args).toStrictEqual({ runId: undefined, suggestion: { target: 'sys:openat', category: 'x' } })
    expect(calls[2]).toEqual({ command: 'backtraces', args: { id: 7 } })
  })
  it('suggestion and dismissal tools take no offset', () => {
    for (const name of ['confirm_suggestion', 'reject_suggestion']) {
      const t = TOOLS.find((x) => x.name === name)!
      expect(Object.keys(t.inputSchema)).not.toContain('offset')
      expect(t.mapArgs({ suggestion: { target: 'sys:openat', category: 'x' }, offset: '0x10' }))
        .toStrictEqual({ runId: undefined, suggestion: { target: 'sys:openat', category: 'x' } })
    }
  })
  it('dismissed_save rejects a stale call-site dismissal instead of widening it', () => {
    const schema = TOOLS.find((x) => x.name === 'dismissed_save')!.inputSchema.dismissed as any
    expect(schema.safeParse([{ target: 't', category: 'root', offset: '0x10' }]).success).toBe(false)
    expect(schema.parse([{ target: 't', category: 'root' }])).toStrictEqual([{ target: 't', category: 'root' }])
  })
  it('dismissed_save keeps a dismissal date', () => {
    const schema = TOOLS.find((x) => x.name === 'dismissed_save')!.inputSchema.dismissed as any
    const d = [{ target: 't', category: 'root', dismissedAt: '2026-12-02T10:00:00.000Z' }]
    expect(schema.parse(d)).toStrictEqual(d)
    expect(schema.safeParse([{ target: 't', category: 'root', dismissedAt: 5 }]).success).toBe(false)
    for (const bad of ['not-a-date', '2026-12-02', 'x'.repeat(1000)]) {
      expect(schema.safeParse([{ target: 't', category: 'root', dismissedAt: bad }]).success, bad.slice(0, 20)).toBe(false)
    }
  })
})
