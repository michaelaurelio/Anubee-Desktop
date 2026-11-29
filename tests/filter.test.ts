import { describe, it, expect } from 'vitest'
import { filterToSql, MAX_SEARCH_LEN, searchToSql, searchHitSql, searchMatchSql, escapeLike } from '@shared/filter'
import type { Filter } from '@shared/filter'

// Pinned output of filterToSql({ text }); the search refactor must not change it.
const TEXT_WHERE =
  "(syscall ILIKE ? OR len(list_filter(coalesce(java_stack, []), x -> x ILIKE ?)) > 0 OR len(list_filter(list_transform(backtrace, b -> b.symbol), s -> s ILIKE ?)) > 0 OR coalesce(array_to_string(args, ' '), '') ILIKE ? OR coalesce(array_to_string(map_values(string_args), ' '), '') ILIKE ? OR coalesce(array_to_string(map_values(fd_args), ' '), '') ILIKE ? OR coalesce(array_to_string(map_values(decoded_args), ' '), '') ILIKE ? OR coalesce(array_to_string(map_values(sock_args), ' '), '') ILIKE ? OR coalesce(array_to_string(map_values(out_args), ' '), '') ILIKE ? OR coalesce(sock_addr, '') ILIKE ?)"

describe('filterToSql', () => {
  it('an empty filter matches everything with no params', () => {
    expect(filterToSql({})).toEqual({ where: 'TRUE', params: [] })
  })

  it('syscall is a bound case-insensitive substring', () => {
    const r = filterToSql({ syscall: 'openat' })
    expect(r.where).toContain('ILIKE ?')
    expect(r.where).toContain('syscall')
    expect(r.params).toEqual(['%openat%'])
  })

  it('tid is an exact bound match', () => {
    expect(filterToSql({ tid: 101 })).toEqual({ where: 'tid = ?', params: [101] })
  })

  it('hasJavaStack true tests a non-empty java_stack, false negates it, no params', () => {
    const t = filterToSql({ hasJavaStack: true })
    expect(t.params).toEqual([])
    expect(t.where).toContain('java_stack')
    expect(t.where).toContain('len(java_stack)')
    const f = filterToSql({ hasJavaStack: false })
    expect(f.where.startsWith('NOT ')).toBe(true)
  })

  it('library is a bound substring over parsed backtrace modules', () => {
    const r = filterToSql({ library: 'libexample' })
    expect(r.where).toContain('backtrace')
    expect(r.params).toEqual(['%libexample%'])
  })

  it('text is bound across syscall, stacks, and all arg fields', () => {
    const r = filterToSql({ text: 'su' })
    expect(r.params).toEqual(Array(10).fill('%su%'))
    // The raw user text must be bound, never inlined into the SQL.
    expect(r.where).not.toContain('su')
    for (const col of ['args', 'string_args', 'fd_args', 'decoded_args', 'sock_args', 'out_args', 'sock_addr']) {
      expect(r.where).toContain(col)
    }
  })

  it('ANDs all present fields, params in field order', () => {
    const r = filterToSql({ syscall: 'openat', tid: 101 })
    expect(r.where).toContain(' AND ')
    expect(r.params).toEqual(['%openat%', 101])
  })

  it('ignores empty strings', () => {
    expect(filterToSql({ syscall: '', library: '', text: '' })).toEqual({ where: 'TRUE', params: [] })
  })

  it('filters by module and symbol (funcs)', () => {
    const { where, params } = filterToSql({ module: 'libc', symbol: 'getProp' })
    expect(where).toContain('module ILIKE ?')
    expect(where).toContain('symbol ILIKE ?')
    expect(params).toEqual(['%libc%', '%getProp%'])
  })

  it('id exact is a bound equality', () => {
    expect(filterToSql({ id: 1500 })).toEqual({ where: 'id = ?', params: [1500] })
  })
  it('id range is an inclusive BETWEEN', () => {
    expect(filterToSql({ id: 1500, idMax: 1600 })).toEqual({ where: 'id BETWEEN ? AND ?', params: [1500, 1600] })
  })
  it('javaMethod is a bound substring over java_stack frames', () => {
    const r = filterToSql({ javaMethod: 'onCreate' })
    expect(r.where).toContain('java_stack')
    expect(r.where).toContain('ILIKE ?')
    expect(r.params).toEqual(['%onCreate%'])
  })
  it('stackSymbol is a bound substring over backtrace symbols', () => {
    const r = filterToSql({ stackSymbol: 'checkRoot' })
    expect(r.where).toContain('backtrace')
    expect(r.where).toContain('b.symbol')
    expect(r.params).toEqual(['%checkRoot%'])
  })

  const TT = { syscalls: ['openat'], natFrames: ['libexample.so!checkRoot'], javaMethods: ['com.x.Y.isRooted'] }

  it('tag.exist:true ORs the three bucket predicates with bound IN lists', () => {
    const r = filterToSql({ tagged: 'yes', tagTargets: TT })
    expect(r.where).toContain('syscall IN (?)')
    expect(r.where).toContain('backtrace')
    expect(r.where).toContain('java_stack')
    expect(r.where.startsWith('NOT ')).toBe(false)
    expect(r.params).toEqual(['openat', 'libexample.so!checkRoot', 'com.x.Y.isRooted'])
  })
  it('tag.exist:false negates the predicate', () => {
    const r = filterToSql({ tagged: 'no', tagTargets: TT })
    expect(r.where.startsWith('NOT ')).toBe(true)
    expect(r.params).toEqual(['openat', 'libexample.so!checkRoot', 'com.x.Y.isRooted'])
  })
  it('an empty tagTargets matches nothing (FALSE), not everything', () => {
    const r = filterToSql({ tagged: 'yes', tagTargets: { syscalls: [], natFrames: [], javaMethods: [] } })
    expect(r.where).toBe('FALSE')
    expect(r.params).toEqual([])
  })
  it('tagName reuses the predicate (renderer pre-scopes the targets)', () => {
    const r = filterToSql({ tagName: 'root', tagTargets: { syscalls: ['openat'], natFrames: [], javaMethods: [] } })
    expect(r.where).toContain('syscall IN (?)')
    expect(r.params).toEqual(['openat'])
  })
  it('tag.exist:false with an all-empty tagTargets matches everything (NOT FALSE)', () => {
    expect(filterToSql({ tagged: 'no', tagTargets: { syscalls: [], natFrames: [], javaMethods: [] } })).toEqual({ where: 'NOT FALSE', params: [] })
  })
})

describe('filterToSql text pin', () => {
  it('text SQL is unchanged by the search refactor', () => {
    expect(filterToSql({ text: 'su' }).where).toBe(TEXT_WHERE)
  })
  it('a search object smuggled into a Filter is ignored by filterToSql', () => {
    const leaked = { tid: 1, search: { text: 'x' } } as unknown as Filter
    expect(filterToSql(leaked)).toEqual(filterToSql({ tid: 1 }))
  })
})

describe('searchToSql', () => {
  it('no search, empty or whitespace text is TRUE', () => {
    for (const s of [undefined, { text: '' }, { text: '   ' }])
      expect(searchToSql(s)).toEqual({ where: 'TRUE', params: [] })
  })
  it('binds the trimmed text into 11 ILIKE params with ESCAPE', () => {
    const r = searchToSql({ text: '  maps ' })
    expect(r.params).toEqual(Array(11).fill('%maps%'))
    expect(r.where).toContain('ILIKE ?')
    expect(r.where).toContain("ESCAPE '\\'")
    expect(r.where).toContain('module')
    expect(r.where).toContain('symbol')
    expect(r.where).not.toContain('maps')
  })
  it('caseSensitive uses LIKE, not ILIKE', () => {
    const r = searchToSql({ text: 'x', caseSensitive: true })
    expect(r.where).toContain(' LIKE ?')
    expect(r.where).not.toContain('ILIKE')
  })
  it('escapes LIKE metacharacters', () => {
    expect(escapeLike('a_b%c\\d')).toBe('a\\_b\\%c\\\\d')
    expect(searchToSql({ text: '50%' }).params[0]).toBe('%50\\%%')
  })
  it('searchHitSql is null without a search, else two aliased columns over 9 params', () => {
    expect(searchHitSql(undefined)).toBeNull()
    expect(searchHitSql({ text: ' ' })).toBeNull()
    const h = searchHitSql({ text: 'x' })!
    expect(h.select).toContain('AS hitStack')
    expect(h.select).toContain('AS hitArgs')
    expect(h.params).toEqual(Array(9).fill('%x%'))
  })
  it('malformed input is no search and never throws', () => {
    for (const s of [{ text: 42 }, null, 'x', 7, {}, { text: null }] as unknown[]) {
      expect(searchToSql(s as never)).toEqual({ where: 'TRUE', params: [] })
      expect(searchHitSql(s as never)).toBeNull()
    }
  })
  it('a non-boolean caseSensitive behaves as case-insensitive', () => {
    const r = searchToSql({ text: 'x', caseSensitive: 'yes' } as unknown as never)
    expect(r.where).toContain('ILIKE ?')
    expect(r).toEqual(searchToSql({ text: 'x' }))
  })
  it('caps the search text at MAX_SEARCH_LEN characters', () => {
    expect(MAX_SEARCH_LEN).toBe(1024)
    const r = searchToSql({ text: 'a'.repeat(5000) })
    expect(r.params[0]).toBe('%' + 'a'.repeat(1024) + '%')
    expect(searchHitSql({ text: 'a'.repeat(5000) })!.params[0]).toBe('%' + 'a'.repeat(1024) + '%')
  })
  it('hit flags are coalesced so they are never NULL', () => {
    const h = searchHitSql({ text: 'x' })!
    expect(h.select).toMatch(/^coalesce\(.*, false\) AS hitStack, coalesce\(.*, false\) AS hitArgs$/)
  })
  it("every placeholder carries ESCAPE '\\'", () => {
    const w = searchToSql({ text: 'x' }).where
    expect(w.split('?').length - 1).toBe(11)
    expect(w.split("ESCAPE '\\'").length - 1).toBe(11)
  })
})

describe('search scope', () => {
  const q = (w: string) => (w.match(/\?/g) ?? []).length
  it('all scope keeps 11 params; each scope ORs only its parts', () => {
    expect(searchToSql({ text: 'x' }).params).toHaveLength(11)
    expect(searchToSql({ text: 'x', scope: 'all' }).params).toHaveLength(11)
    expect(searchToSql({ text: 'x', scope: 'syscall' }).params).toHaveLength(2)
    expect(searchToSql({ text: 'x', scope: 'args' }).params).toHaveLength(7)
    expect(searchToSql({ text: 'x', scope: 'stack' }).params).toHaveLength(2)
    for (const scope of ['all', 'syscall', 'args', 'stack'] as const) {
      const r = searchToSql({ text: 'x', scope })
      expect(q(r.where)).toBe(r.params.length)
    }
    expect(searchToSql({ text: 'x', scope: 'args' }).where).not.toMatch(/syscall|java_stack|backtrace|symbol/)
  })
  it('an unknown scope means all', () => {
    expect(searchToSql({ text: 'x', scope: 'bogus' as never }).params).toHaveLength(11)
  })
  it('searchMatchSql is null without a search; placeholders match params in every scope', () => {
    expect(searchMatchSql(undefined)).toBeNull()
    expect(searchMatchSql({ text: '  ' })).toBeNull()
    for (const scope of ['all', 'syscall', 'args', 'stack'] as const) {
      const m = searchMatchSql({ text: 'a%b', scope })!
      expect(q(m.select)).toBe(m.params.length)
      expect(m.params.every((p) => p === '%a\\%b%')).toBe(true)
      expect(m.select).toMatch(/AS hitWhere/)
      expect(m.select).toMatch(/AS snippet/)
    }
  })
  it('searchMatchSql caps the snippet at 512 characters', () => {
    expect(searchMatchSql({ text: 'x' })!.select).toMatch(/512/)
  })
})
