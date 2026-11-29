// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { SearchPage, SearchRow } from '../src/shared/search'
import type { Search } from '../src/shared/filter'

type Popup = typeof import('../src/renderer/search-popup')
type Modal = typeof import('../src/renderer/modal')
let P: Popup
let M: Modal

function mkRows(n: number, from = 1): SearchRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: from + i, tid: 7, label: 'openat', snippet: `path /xbin/su ${from + i}`, where: 'args' as const,
  }))
}
function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

type Pg = { limit: number; offset: number }
let run: ReturnType<typeof vi.fn<(s: Search, p: Pg) => Promise<SearchPage>>>
let jump: ReturnType<typeof vi.fn<(id: number) => Promise<boolean | null>>>
let ctx: { filterText: string; total: number; engine: 'syscall' | 'func' }

const q = <T extends Element = HTMLElement>(s: string) => document.querySelector(s) as T
const input = () => q<HTMLInputElement>('.sp-input input')
const rowsEl = () => Array.from(document.querySelectorAll('.sp-row')) as HTMLElement[]
async function type(v: string) {
  input().value = v
  input().dispatchEvent(new Event('input', { bubbles: true }))
}
async function typeAndRun(v: string) {
  await type(v)
  await vi.advanceTimersByTimeAsync(250)
}
function key(k: string) {
  input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  document.body.innerHTML = ''
  M = await import('../src/renderer/modal')
  P = await import('../src/renderer/search-popup')
  ctx = { filterText: 'magisk', total: 19, engine: 'syscall' }
  run = vi.fn(async (_s: Search, _p: Pg): Promise<SearchPage> => ({ total: 3, rows: mkRows(3) }))
  jump = vi.fn(async (_id: number) => true)
  P.wireSearchPopup({ run, jump, context: () => ctx })
})
afterEach(() => { M.closeModal(); vi.useRealTimers() })

describe('search popup', () => {
  it('opens a centred modal titled "Search records" with the context subtitle and focuses the input', () => {
    P.openSearchPopup()
    expect(q('.modal-title').textContent).toBe('Search records')
    expect(q('.modal-sub').textContent).toBe('in filter magisk · 19 rows')
    expect(document.activeElement).toBe(input())
    expect(P.isSearchPopupOpen()).toBe(true)
    expect(q('.modal-backdrop').classList.contains('search-popup')).toBe(true)
    M.closeModal()
    ctx.filterText = ''
    P.openSearchPopup()
    expect(q('.modal-sub').textContent).toBe('no filter · 19 rows')
    expect(input().maxLength).toBe(1024)
  })

  it('backdrop mousedown does not close; Esc and the x close and keep the state', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    q('.modal-backdrop').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(P.isSearchPopupOpen()).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(P.isSearchPopupOpen()).toBe(false)
    expect(P.searchPopupState()).toEqual({ text: 'xbin', caseSensitive: false, scope: 'all', open: false, activeId: 1 })
    P.openSearchPopup()
    await vi.advanceTimersByTimeAsync(0)
    q<HTMLButtonElement>('.modal-x').click()
    expect(P.searchPopupState().open).toBe(false)
    expect(P.searchPopupState().text).toBe('xbin')
  })

  it('runs 250 ms after typing, with the trimmed text, scope all, offset 0 limit 100', async () => {
    P.openSearchPopup()
    await type('  xbin ')
    await vi.advanceTimersByTimeAsync(249)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith({ text: 'xbin', caseSensitive: false, scope: 'all' }, { limit: 100, offset: 0 })
  })

  it('Aa and scope re-run at once', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    run.mockClear()
    const aa = q<HTMLButtonElement>('.sp-case')
    expect(aa.title).toBe('Match case')
    aa.click()
    expect(aa.getAttribute('aria-pressed')).toBe('true')
    expect(run).toHaveBeenLastCalledWith({ text: 'xbin', caseSensitive: true, scope: 'all' }, { limit: 100, offset: 0 })
    const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.sp-scope button')).find(b => b.textContent === 'args')!
    btn.click()
    expect(run).toHaveBeenLastCalledWith({ text: 'xbin', caseSensitive: true, scope: 'args' }, { limit: 100, offset: 0 })
    expect(P.searchPopupState().scope).toBe('args')
    M.closeModal()
    ctx.engine = 'func'
    P.openSearchPopup()
    const labels = Array.from(document.querySelectorAll('.sp-scope button')).map(b => b.textContent)
    expect(labels).toEqual(['all', 'fn', 'args', 'stack'])
  })

  it('renders count, rows, where tags and footer position', async () => {
    run.mockResolvedValue({ total: 1284, rows: [...mkRows(2), { id: 9, tid: 1, label: 'x', snippet: 'frame', where: 'stack' }] })
    P.openSearchPopup()
    await typeAndRun('xbin')
    expect(q('.sp-count').textContent).toBe('1,284 matches')
    expect(rowsEl()).toHaveLength(3)
    expect(rowsEl()[0].classList.contains('on')).toBe(true)
    expect(rowsEl()[0].querySelector('.sp-where')!.textContent).toBe('arg')
    expect(rowsEl()[2].querySelector('.sp-where')!.textContent).toBe('stack')
    expect(rowsEl()[0].querySelector('mark')!.textContent).toBe('xbin')
    expect(q('.sp-pos').textContent).toBe('1 / 1,284')
    expect(q('.sp-foot').textContent).toContain('↑ ↓ move · Enter / click jump · Esc close')
    run.mockResolvedValue({ total: 0, rows: [] })
    await typeAndRun('nothing')
    expect(q('.sp-count').textContent).toBe('no matches')
    run.mockClear()
    await typeAndRun('   ')
    expect(q('.sp-count').textContent).toBe('')
    expect(rowsEl()).toHaveLength(0)
    expect(run).not.toHaveBeenCalled()
  })

  it('arrow keys move the highlight without jumping', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    input().dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    key('ArrowDown')
    expect(rowsEl()[2].classList.contains('on')).toBe(true)
    expect(q('.sp-pos').textContent).toBe('3 / 3')
    key('ArrowDown')
    expect(q('.sp-pos').textContent).toBe('3 / 3')
    key('ArrowUp')
    expect(q('.sp-pos').textContent).toBe('2 / 3')
    expect(jump).not.toHaveBeenCalled()
  })

  it('Enter and click jump and keep the popup open', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    key('Enter')
    expect(jump).toHaveBeenCalledWith(1)
    rowsEl()[2].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(jump).toHaveBeenLastCalledWith(3)
    expect(rowsEl()[2].classList.contains('on')).toBe(true)
    expect(P.searchPopupState().activeId).toBe(3)
    expect(P.isSearchPopupOpen()).toBe(true)
    expect(document.activeElement).toBe(input())
  })

  it('Enter on a stale list runs the search instead of jumping', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    run.mockClear()
    await type('other')
    key('Enter')
    expect(run).toHaveBeenCalledWith({ text: 'other', caseSensitive: false, scope: 'all' }, { limit: 100, offset: 0 })
    expect(jump).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('Enter during an in-flight Aa re-run runs the search instead of jumping', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    const re = deferred<SearchPage>()
    run.mockReturnValueOnce(re.promise)
    q<HTMLButtonElement>('.sp-case').click()
    jump.mockClear(); run.mockClear()
    key('Enter')
    expect(jump).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a jump miss shows "not in the current table"', async () => {
    jump.mockResolvedValue(false)
    P.openSearchPopup()
    await typeAndRun('xbin')
    key('Enter')
    await vi.advanceTimersByTimeAsync(0)
    expect(q('.sp-count').textContent).toBe('not in the current table')
  })

  it('a stale jump miss cannot paint in a reopened popup', async () => {
    const j = deferred<boolean>()
    jump.mockReturnValueOnce(j.promise)
    P.openSearchPopup()
    await typeAndRun('xbin')
    key('Enter')
    M.closeModal()
    P.openSearchPopup()
    await vi.advanceTimersByTimeAsync(0)
    j.resolve(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(q('.sp-count').textContent).not.toBe('not in the current table')
  })

  it('a dropped jump (null) shows no miss', async () => {
    jump.mockResolvedValue(null)
    P.openSearchPopup()
    await typeAndRun('xbin')
    key('Enter')
    await vi.advanceTimersByTimeAsync(0)
    expect(q('.sp-count').textContent).toBe('3 matches')
  })

  it('a jump in flight when the popup closes does not page or select', async () => {
    const { makeRecordJump } = await import('../src/renderer/record-jump')
    const pos = deferred<number>()
    const goTo = vi.fn(async (_o: number) => {})
    const select = vi.fn()
    const real = makeRecordJump({
      position: () => pos.promise,
      total: () => 251340,
      offset: () => 0,
      pageSize: 500,
      goTo,
      rows: () => [],
      select,
      canSelect: () => P.isSearchPopupOpen(),
    })
    P.wireSearchPopup({ run, jump: real, context: () => ctx })
    P.openSearchPopup()
    await typeAndRun('xbin')
    key('Enter')
    P.closeSearchPopup()
    pos.resolve(123456)
    await vi.advanceTimersByTimeAsync(0)
    expect(goTo).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  it('drops stale responses', async () => {
    const a = deferred<SearchPage>(), b = deferred<SearchPage>()
    run.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    P.openSearchPopup()
    await typeAndRun('one')
    await typeAndRun('two')
    b.resolve({ total: 1, rows: mkRows(1, 50) })
    await vi.advanceTimersByTimeAsync(0)
    a.resolve({ total: 2, rows: mkRows(2, 10) })
    await vi.advanceTimersByTimeAsync(0)
    expect(rowsEl().map(r => r.dataset.id)).toEqual(['50'])
    expect(q('.sp-count').textContent).toBe('1 match')
  })

  it('loads the next 100 when scrolled near the bottom, until total', async () => {
    run.mockImplementation(async (_s: Search, p: Pg) => ({ total: 150, rows: mkRows(p.offset === 0 ? 100 : 50, p.offset + 1) }))
    P.openSearchPopup()
    await typeAndRun('xbin')
    const list = q('.sp-list')
    Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true })
    Object.defineProperty(list, 'clientHeight', { value: 300, configurable: true })
    Object.defineProperty(list, 'scrollTop', { value: 100, configurable: true })
    list.dispatchEvent(new Event('scroll'))
    expect(run).toHaveBeenCalledTimes(1)
    Object.defineProperty(list, 'scrollTop', { value: 670, configurable: true })
    list.dispatchEvent(new Event('scroll'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenLastCalledWith({ text: 'xbin', caseSensitive: false, scope: 'all' }, { limit: 100, offset: 100 })
    expect(rowsEl()).toHaveLength(150)
    list.dispatchEvent(new Event('scroll'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('reopen restores text, case, scope and highlight, and re-runs', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    q<HTMLButtonElement>('.sp-case').click()
    Array.from(document.querySelectorAll<HTMLButtonElement>('.sp-scope button')).find(b => b.textContent === 'args')!.click()
    await vi.advanceTimersByTimeAsync(0)
    key('ArrowDown')
    M.closeModal()
    run.mockClear()
    P.openSearchPopup()
    expect(input().value).toBe('xbin')
    expect(q('.sp-case').getAttribute('aria-pressed')).toBe('true')
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledWith({ text: 'xbin', caseSensitive: true, scope: 'args' }, { limit: 100, offset: 0 })
    expect(rowsEl()[1].classList.contains('on')).toBe(true)
    M.closeModal()
    run.mockResolvedValue({ total: 1, rows: mkRows(1, 40) })
    P.openSearchPopup()
    await vi.advanceTimersByTimeAsync(0)
    expect(rowsEl()[0].classList.contains('on')).toBe(true)
    expect(P.searchPopupState().activeId).toBe(40)
  })

  it('refreshSearchPopup re-runs only while open; runChanged drops the highlight', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    key('ArrowDown')
    run.mockClear()
    P.refreshSearchPopup()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    expect(P.searchPopupState().activeId).toBe(2)
    run.mockResolvedValue({ total: 1, rows: mkRows(1, 30) })
    P.refreshSearchPopup({ runChanged: true })
    expect(P.searchPopupState().activeId).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(P.searchPopupState().activeId).toBe(30)
    M.closeModal()
    run.mockClear()
    P.refreshSearchPopup()
    expect(run).not.toHaveBeenCalled()
  })

  it('a run change while closed drops the highlight without searching', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    key('ArrowDown')
    expect(P.searchPopupState().activeId).not.toBeNull()
    M.closeModal()
    run.mockClear()
    P.refreshSearchPopup({ runChanged: true })
    expect(P.searchPopupState().activeId).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('only the result list scrolls', () => {
    P.openSearchPopup()
    const list = q('.sp-list')
    for (const s of ['.modal-head', '.sp-input', '.sp-meta', '.sp-foot']) {
      expect(list.contains(q(s))).toBe(false)
      expect(q(s)).toBeTruthy()
    }
    expect(list.className).toContain('sp-list')
  })

  function nearBottom() {
    const list = q('.sp-list')
    Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true })
    Object.defineProperty(list, 'clientHeight', { value: 300, configurable: true })
    Object.defineProperty(list, 'scrollTop', { value: 700, configurable: true })
    list.dispatchEvent(new Event('scroll'))
  }

  it('a click or Enter during an in-flight load-more still jumps and load-more completes', async () => {
    const more = deferred<SearchPage>()
    run.mockResolvedValueOnce({ total: 150, rows: mkRows(100) }).mockReturnValueOnce(more.promise)
    P.openSearchPopup()
    await typeAndRun('xbin')
    nearBottom()
    rowsEl()[4].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    key('Enter')
    expect(jump).toHaveBeenCalledTimes(2)
    more.resolve({ total: 250, rows: mkRows(50, 101) })
    await vi.advanceTimersByTimeAsync(0)
    expect(rowsEl()).toHaveLength(150)
    run.mockResolvedValueOnce({ total: 250, rows: mkRows(50, 151) })
    nearBottom()
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('a click during an in-flight Aa re-run still renders the new results', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    const re = deferred<SearchPage>()
    run.mockReturnValueOnce(re.promise)
    q<HTMLButtonElement>('.sp-case').click()
    rowsEl()[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(jump).toHaveBeenCalledWith(2)
    re.resolve({ total: 1, rows: mkRows(1, 70) })
    await vi.advanceTimersByTimeAsync(0)
    expect(rowsEl().map(r => r.dataset.id)).toEqual(['70'])
    expect(q('.sp-count').textContent).toBe('1 match')
  })

  it('a near-bottom scroll during an in-flight re-run does not load more', async () => {
    run.mockResolvedValueOnce({ total: 150, rows: mkRows(100) })
    P.openSearchPopup()
    await typeAndRun('xbin')
    const re = deferred<SearchPage>()
    run.mockReturnValueOnce(re.promise)
    q<HTMLButtonElement>('.sp-case').click()
    run.mockClear()
    nearBottom()
    expect(run).not.toHaveBeenCalled()
    re.resolve({ total: 2, rows: mkRows(2, 80) })
    await vi.advanceTimersByTimeAsync(0)
    expect(rowsEl()).toHaveLength(2)
  })

  it('the header carries a search icon before the title', () => {
    P.openSearchPopup()
    const head = q('.modal-head')
    expect(head.querySelector('svg use')!.getAttribute('href')).toBe('#i-search')
    expect(head.firstElementChild!.tagName.toLowerCase()).toBe('svg')
  })

  it('renders HTML-looking snippets as text', async () => {
    run.mockResolvedValue({ total: 1, rows: [{ id: 1, tid: 1, label: '<b>x</b>', snippet: '<img src=x onerror=1>xbin', where: 'args' }] })
    P.openSearchPopup()
    await typeAndRun('xbin')
    expect(q('.sp-list').querySelector('img')).toBeNull()
    expect(q('.sp-list').querySelector('b')).toBeNull()
    expect(rowsEl()[0].textContent).toContain('<img src=x onerror=1>xbin')
  })

  it('closeSearchPopup closes the open popup and keeps its state', async () => {
    P.openSearchPopup()
    await typeAndRun('xbin')
    q<HTMLButtonElement>('.sp-case').click()
    Array.from(document.querySelectorAll<HTMLButtonElement>('.sp-scope button')).find(b => b.textContent === 'args')!.click()
    await vi.advanceTimersByTimeAsync(0)
    key('ArrowDown')
    P.closeSearchPopup()
    expect(P.isSearchPopupOpen()).toBe(false)
    expect(M.isModalOpen()).toBe(false)
    expect(P.searchPopupState()).toEqual({ text: 'xbin', caseSensitive: true, scope: 'args', open: false, activeId: 2 })
  })

  it('closeSearchPopup leaves another open modal alone', () => {
    M.showModal({ title: 'Open', render: () => {} })
    P.closeSearchPopup()
    expect(M.isModalOpen()).toBe(true)
  })
})
