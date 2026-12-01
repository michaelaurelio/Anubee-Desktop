// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderTagEditor, applyTagChange, type TagEditorOpts } from '../src/renderer/tag-view'
import { CATEGORIES, type Tag } from '../src/shared/project-store'

const TARGET = 'nat:base.apk -> libexample.so'
const tag = (over: Partial<Tag> = {}): Tag => ({
  target: TARGET, category: 'root', source: 'manual', createdAt: 'T0', ...over,
})
const flush = (): Promise<void> => new Promise(r => setTimeout(r))
// root on the whole node + a heuristic hook at an offset.
const TWO = (): Tag[] => [
  tag({ note: 'su path probe' }),
  tag({ category: 'hook', offset: '0x1a2c', source: 'heuristic', confidence: 0.82 }),
]

function setup(initial: Tag[], over: Partial<TagEditorOpts> = {}) {
  const tags = [...initial]
  const host = document.createElement('div')
  document.body.appendChild(host)
  const opts: TagEditorOpts = {
    target: TARGET,
    getTags: () => tags,
    onAdd: vi.fn(async (t: Tag) => { tags.push(t) }),
    onRemove: vi.fn(async (_t: string, off: string | undefined, cat: string) => {
      const i = tags.findIndex(x => x.offset === off && x.category === cat)
      if (i >= 0) tags.splice(i, 1)
    }),
    onClose: vi.fn(),
    now: () => 'T',
    ...over,
  }
  renderTagEditor(host, opts)
  const q = <T extends Element = HTMLElement>(sel: string): T => host.querySelector(sel) as T
  const qa = (sel: string): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(sel)]
  const pill = (c: string): HTMLButtonElement => q<HTMLButtonElement>(`.te-pill[data-cat="${c}"]`)
  const note = (): HTMLInputElement => q<HTMLInputElement>('input.te-note')
  const enter = (): void => { note().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) }
  return { host, opts, tags, q, qa, pill, note, enter }
}

beforeEach(() => { document.body.innerHTML = '' })

describe('renderTagEditor', () => {
  it('renders header and one row per tag', () => {
    const { host, q, qa } = setup(TWO())
    expect(q('.te-title').textContent).toBe('libexample.so')
    expect(q('.te-sub').textContent).toBe('native · base.apk')
    expect(qa('.te-row')).toHaveLength(2)
    expect(qa('.te-row .cat-chip').map(e => e.textContent)).toEqual(['root', 'hook'])
    expect(qa('.te-meta').map(e => e.textContent)).toEqual(['su path probe', '@ 0x1a2c'])
    expect(qa('.te-src').map(e => e.textContent)).toEqual(['manual', 'heuristic 0.82'])
    expect(host.textContent).not.toContain('Tags on this node')
    expect(q('.te-add-btn').textContent).toBe('Add')
  })

  it('omits the tag list when the target has no tags', () => {
    const { q } = setup([])
    expect(q('.te-tags')).toBeNull()
  })

  it('dims whole-node categories only and preselects the first free', () => {
    const { pill } = setup(TWO())
    expect(pill('root').disabled).toBe(true)
    expect(pill('hook').disabled).toBe(false)
    expect(pill('debugger').classList.contains('on')).toBe(true)
  })

  it('Add saves a manual whole-node tag and refreshes in place', async () => {
    const { opts, q, qa, pill, note } = setup(TWO())
    note().value = 'ptrace self-attach'
    q<HTMLButtonElement>('.te-add-btn').click()
    expect(opts.onAdd).toHaveBeenCalledWith({
      target: TARGET, category: 'debugger', note: 'ptrace self-attach', source: 'manual', createdAt: 'T',
    })
    await flush()
    expect(qa('.te-row')).toHaveLength(3)
    expect(pill('debugger').disabled).toBe(true)
    expect(note().value).toBe('')
  })

  it('Enter in the note adds', async () => {
    const { opts, enter } = setup([])
    enter()
    await flush()
    expect(opts.onAdd).toHaveBeenCalledTimes(1)
  })

  it('a second Add while saving is ignored', () => {
    const { opts, q, enter } = setup([], { onAdd: vi.fn(() => new Promise<void>(() => {})) })
    q<HTMLButtonElement>('.te-add-btn').click()
    q<HTMLButtonElement>('.te-add-btn').click()
    enter()
    expect(opts.onAdd).toHaveBeenCalledTimes(1)
  })

  it('a failed save keeps the note', async () => {
    const { note, q } = setup([], { onAdd: vi.fn(async () => { throw new Error('disk full') }) })
    note().value = 'keep me'
    q<HTMLButtonElement>('.te-add-btn').click()
    await flush()
    expect(note().value).toBe('keep me')
    expect(q<HTMLButtonElement>('.te-add-btn').disabled).toBe(false)
  })

  it('a failed save wired like main.ts leaves no ghost row and retries the same category', async () => {
    let store: Tag[] = TWO()
    const persist = vi.fn(async () => { throw new Error('disk full') })
    const { q, qa, pill, note, enter, opts } = setup([], {
      getTags: () => store,
      onAdd: vi.fn((t: Tag) => applyTagChange(() => store, x => { store = x }, x => [...x, t], persist)),
    })
    note().value = 'ptrace self-attach'
    enter()
    await flush()
    expect(qa('.te-row')).toHaveLength(2)
    expect(pill('debugger').classList.contains('on')).toBe(true)
    expect(note().value).toBe('ptrace self-attach')
    enter()
    await flush()
    expect((opts.onAdd as ReturnType<typeof vi.fn>).mock.calls.map(c => (c[0] as Tag).category)).toEqual(['debugger', 'debugger'])
    expect(q<HTMLButtonElement>('.te-add-btn').disabled).toBe(false)
  })

  it('all six taken disables every pill and Add', () => {
    const { qa, q } = setup(CATEGORIES.map(category => tag({ category })))
    expect(qa('.te-pill').every(p => (p as HTMLButtonElement).disabled)).toBe(true)
    expect(q<HTMLButtonElement>('.te-add-btn').disabled).toBe(true)
  })

  it('notes render as text', () => {
    const { q } = setup([tag({ note: '<b>x</b>' })])
    expect(q('.te-meta').textContent).toBe('<b>x</b>')
    expect(q('.te-row b')).toBeNull()
  })

  it('delete removes and refreshes', async () => {
    const { opts, qa } = setup(TWO())
    qa('.te-del')[1].click()
    expect(opts.onRemove).toHaveBeenCalledWith(TARGET, '0x1a2c', 'hook')
    await flush()
    expect(qa('.te-row')).toHaveLength(1)
  })

  it('close button calls onClose', () => {
    const { opts, q } = setup([])
    q<HTMLButtonElement>('.te-close').click()
    expect(opts.onClose).toHaveBeenCalledTimes(1)
  })
})
