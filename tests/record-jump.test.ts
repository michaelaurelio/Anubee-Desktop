import { describe, it, expect, vi } from 'vitest'
import { makeRecordJump, type JumpDeps } from '../src/renderer/record-jump'
import { lastPageOffset } from '../src/renderer/table-pager'
import type { TableRow } from '../src/shared/table'

const PAGE = 500
const rowsFrom = (start: number, n: number): TableRow[] =>
  Array.from({ length: n }, (_, i) => ({ id: start + i } as unknown as TableRow))

function setup(over: Partial<Omit<JumpDeps, "total">> & { total?: number; startOffset?: number; pos?: (id: number) => Promise<number> } = {}) {
  const total = over.total ?? 251340
  let off = over.startOffset ?? 0
  let cur: TableRow[] = rowsFrom(off + 1, Math.min(PAGE, total - off))
  const goTo = vi.fn(async (o: number) => { off = o; cur = rowsFrom(o + 1, Math.min(PAGE, total - o)) })
  const select = vi.fn()
  const deps: JumpDeps = {
    position: over.pos ?? (async (id) => id),
    total: () => total,
    offset: () => off,
    pageSize: PAGE,
    goTo: over.goTo ?? goTo,
    rows: over.rows ?? (() => cur),
    select,
    ...(over.select ? { select: over.select } : {}),
    ...(over.canSelect ? { canSelect: over.canSelect } : {}),
  }
  return { jump: makeRecordJump(deps), goTo, select: deps.select as ReturnType<typeof vi.fn> }
}

describe('makeRecordJump', () => {
  it('stays on the page when the record is on it', async () => {
    const { jump, goTo, select } = setup()
    expect(await jump(10)).toBe(true)
    expect(goTo).not.toHaveBeenCalled()
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: 10 }), 9)
  })
  it('pages to the record across pages (500-row pages)', async () => {
    const { jump, goTo, select } = setup({ pos: async () => 123456 })
    // row ids equal positions in this fake table
    expect(await jump(123456)).toBe(true)
    expect(goTo).toHaveBeenCalledWith(123000)
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: 123456 }), 455)
  })
  it('page boundaries: 500 -> 0, 501 -> 500, last row -> last page', async () => {
    const total = 251340
    const a = setup({ total, startOffset: 1000 })
    expect(await a.jump(500)).toBe(true)
    expect(a.goTo).toHaveBeenCalledWith(0)
    const b = setup({ total })
    expect(await b.jump(501)).toBe(true)
    expect(b.goTo).toHaveBeenCalledWith(500)
    const c = setup({ total })
    expect(await c.jump(total)).toBe(true)
    expect(c.goTo).toHaveBeenCalledWith(lastPageOffset(total, PAGE))
    expect(c.select).toHaveBeenCalledWith(expect.objectContaining({ id: total }), (total - 1) % PAGE)
  })
  it('position 0 returns false and does nothing', async () => {
    const { jump, goTo, select } = setup({ pos: async () => 0 })
    expect(await jump(5)).toBe(false)
    expect(goTo).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })
  it('a row missing after paging returns false and selects nothing', async () => {
    const { jump, select } = setup({ pos: async () => 123456 })
    expect(await jump(999999999)).toBe(false)
    expect(select).not.toHaveBeenCalled()
  })
  it('rapid jumps: only the last one selects', async () => {
    let release!: (n: number) => void
    const first = new Promise<number>((r) => { release = r })
    let calls = 0
    const { jump, select } = setup({ pos: () => (++calls === 1 ? first : Promise.resolve(20)) })
    const p1 = jump(10)
    const p2 = jump(20)
    expect(await p2).toBe(true)
    release(10)
    expect(await p1).toBe(false)
    expect(select).toHaveBeenCalledTimes(1)
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: 20 }), 19)
  })
  it('a jump superseded during goTo does not select', async () => {
    let finish!: () => void
    const slow = vi.fn(() => new Promise<void>((r) => { finish = r }))
    const { jump, select } = setup({ pos: async (id) => id, goTo: slow })
    const p1 = jump(123456)
    await Promise.resolve(); await Promise.resolve()
    const p2 = jump(5)
    finish()
    expect(await p1).toBe(false)
    await p2
    expect(select).toHaveBeenCalledTimes(1)
  })
  it('returns false instead of throwing when position or goTo rejects', async () => {
    const a = setup({ pos: async () => { throw new Error('x') } })
    expect(await a.jump(1)).toBe(false)
    const b = setup({ pos: async () => 123456, goTo: async () => { throw new Error('y') } })
    expect(await b.jump(123456)).toBe(false)
    expect(b.select).not.toHaveBeenCalled()
  })
  it('two rapid picks on another page end with the second selected (offset moves before render)', async () => {
    const total = 251340
    let requested = 0
    let rendered = 0
    let cur = rowsFrom(1, PAGE)
    const select = vi.fn()
    const jump = makeRecordJump({
      position: async (id) => id,
      total: () => total,
      offset: () => rendered,
      pageSize: PAGE,
      goTo: async (o) => {
        requested = o // like main.ts: the offset moves at once...
        await new Promise((r) => setTimeout(r, 5))
        rendered = requested // ...but the page renders later
        cur = rowsFrom(o + 1, PAGE)
      },
      rows: () => cur,
      select,
    })
    const p1 = jump(123456)
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    const p2 = jump(123460)
    expect(await p2).toBe(true)
    expect(await p1).toBe(false)
    expect(select).toHaveBeenCalledTimes(1)
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: 123460 }), 459)
  })
  it('a current-page pick right after a pending other-page pick pages again and ends on the right page', async () => {
    // models main.ts: optimistic tableOffset, epoch-guarded refresh, rendered state set on render
    const total = 251340
    let tableOffset = 0
    let renderedOffset = 0
    let tableRows = rowsFrom(1, PAGE)
    let epoch = 0
    const refresh = async () => {
      const e = ++epoch
      const req = tableOffset
      await new Promise((r) => setTimeout(r, 5))
      if (e !== epoch) return
      renderedOffset = req
      tableRows = rowsFrom(req + 1, PAGE)
    }
    const select = vi.fn()
    const jump = makeRecordJump({
      position: async (id) => id,
      total: () => total,
      offset: () => (tableOffset === renderedOffset ? renderedOffset : NaN),
      pageSize: PAGE,
      goTo: async (o) => { tableOffset = o; await refresh() },
      rows: () => tableRows,
      select,
    })
    const p1 = jump(123456) // page 123000, not drawn
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    const p2 = jump(10) // page 0, the page still drawn
    expect(await p2).toBe(true)
    expect(await p1).toBe(false)
    expect(renderedOffset).toBe(0)
    expect(tableOffset).toBe(0)
    expect(select).toHaveBeenCalledTimes(1)
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: 10 }), 9)
    expect(tableRows.some((r) => r.id === 10)).toBe(true)
  })
  it('a jump that resolves while canSelect() is false does nothing and reports no miss', async () => {
    const { jump, goTo, select } = setup({ pos: async () => 123456, canSelect: () => false })
    expect(await jump(123456)).toBeNull()
    expect(goTo).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })
  it('a jump whose canSelect() turns false during goTo does not select', async () => {
    let allowed = true
    let finish!: () => void
    const slow = vi.fn(() => new Promise<void>((r) => { finish = r }))
    const { jump, select } = setup({ pos: async () => 123456, goTo: slow, canSelect: () => allowed })
    const p = jump(123456)
    await Promise.resolve(); await Promise.resolve()
    expect(slow).toHaveBeenCalledTimes(1)
    allowed = false
    finish()
    expect(await p).toBeNull()
    expect(select).not.toHaveBeenCalled()
  })
  it('a same-page jump whose canSelect() is false does not select', async () => {
    const { jump, goTo, select } = setup({ canSelect: () => false })
    expect(await jump(10)).toBeNull()
    expect(goTo).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })
  it('a missing record still reports a miss while canSelect() is true', async () => {
    const { jump } = setup({ pos: async () => 0, canSelect: () => true })
    expect(await jump(5)).toBe(false)
  })
})
