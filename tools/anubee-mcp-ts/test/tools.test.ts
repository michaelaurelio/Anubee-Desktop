import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { TOOLS } from '../src/tools.js'

const COMMANDS = [
  'graph.runs', 'graph.coverage', 'graph.table', 'graph.count', 'graph.eventById', 'graph.recordChain',
  'graph.nodeEvents', 'graph.nodeEventCount', 'graph.slice', 'graph.stackRollup', 'graph.nodeOffsets',
  'graph.highlightSets', 'graph.diffTable', 'graph.diffSlice', 'rasp.suggest', 'rasp.rules.get', 'tags.load',
  'tags.orphans', 'suggest.dismissed.get', 'nativelib.table', 'backtraces', 'view.get',
  'run.loadByPath', 'run.loadCompareByPath', 'tags.save', 'suggest.dismissed.save', 'suggest.confirm',
  'suggest.reject', 'rasp.rules.save', 'rasp.rules.preview', 'findings.export',
  'capture.preflight', 'capture.start', 'capture.stop', 'nativelib.startLive', 'nativelib.stopLive',
  'nativelib.verify', 'nativelib.dumpLib', 'nativelib.exportArtifact',
]

describe('search input', () => {
  const q = TOOLS.find(t => t.name === 'list_events')!
  const c = TOOLS.find(t => t.name === 'count_events')!
  it('list_events and count_events forward search', () => {
    expect(q.mapArgs({ filter: {}, search: { text: 'maps' } })).toMatchObject({ search: { text: 'maps' } })
    expect(c.mapArgs({ search: { text: 'maps', caseSensitive: true } })).toMatchObject({ search: { text: 'maps', caseSensitive: true } })
  })
  it('rejects oversized search text at the tool boundary', () => {
    for (const t of [q, c]) {
      const schema = z.object(t.inputSchema)
      expect(schema.safeParse({ search: { text: 'a'.repeat(1024) } }).success).toBe(true)
      expect(schema.safeParse({ search: { text: 'a'.repeat(1025) } }).success).toBe(false)
    }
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
    const js = z.toJSONSchema(z.object(TOOLS.find(t => t.name === 'list_events')!.inputSchema)) as
      { properties: Record<string, { description?: string }> }
    expect(js.properties.filter.description).toMatch(/^Filter\b/)
    expect(js.properties.filter.description).toMatch(/graph/)
    expect(js.properties.search.description).toMatch(/^Search\b/)
    expect(js.properties.search.description).toMatch(/within the filtered/)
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
    await run('confirm_suggestion', { suggestion: { target: 'sys:openat', category: 'x' }, offset: '0x10' })
    await run('backtraces', { id: 7 })
    expect(calls[0]).toEqual({ command: 'graph.table', args: { filter: { syscall: 'openat' }, page: { limit: 100, offset: 0 }, runId: 2 } })
    expect(calls[1].command).toBe('suggest.confirm')
    expect(calls[1].args).toMatchObject({ suggestion: { target: 'sys:openat' }, offset: '0x10' })
    expect(calls[2]).toEqual({ command: 'backtraces', args: { id: 7 } })
  })
})
