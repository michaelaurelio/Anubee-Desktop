import type { RaspCategory } from './project-store'

export interface TagTargets {
  syscalls: string[]    // from sys:<name> tags
  natFrames: string[]   // "mod!sym" from nat:<mod>!<sym> tags
  javaMethods: string[] // cleaned method from java:<method> tags
}

export interface Filter {
  syscall?: string
  tid?: number
  hasJavaStack?: boolean   // java.exist
  library?: string         // stack.lib
  module?: string          // fn.lib
  symbol?: string          // fn.sym
  text?: string
  id?: number              // id:N or lower bound of id:A-B
  idMax?: number           // upper bound of id:A-B
  javaMethod?: string      // java.method
  stackSymbol?: string     // stack.sym
  tagged?: 'yes' | 'no'    // tag.exist
  tagName?: RaspCategory   // tag.name
  tagTargets?: TagTargets  // injected by the renderer when tagged/tagName is set
}

// The offset suffix graph-shape strips to form nat:/java: node ids. Kept in sync
// with graph-shape's JAVA_DEXPC so a live frame matches a stored tag target.
const OFFSET_STRIP = "regexp_replace(%s, '\\+0x[0-9a-fA-F]+$', '')"

// Build the bounded tag predicate from injected target buckets. Empty buckets
// contribute nothing; an all-empty set is FALSE (a record can reach no target).
function tagPredicate(tt: { syscalls: string[]; natFrames: string[]; javaMethods: string[] },
                      params: unknown[]): string {
  const ors: string[] = []
  if (tt.syscalls.length) {
    ors.push(`syscall IN (${tt.syscalls.map(() => '?').join(', ')})`)
    params.push(...tt.syscalls)
  }
  if (tt.natFrames.length) {
    const strip = OFFSET_STRIP.replace('%s', 's')
    ors.push(
      `len(list_filter(list_transform(backtrace, b -> b.symbol), ` +
        `s -> NOT (starts_with(s, '0x') AND NOT contains(s, '!')) ` +
        `AND ${strip} IN (${tt.natFrames.map(() => '?').join(', ')}))) > 0`,
    )
    params.push(...tt.natFrames)
  }
  if (tt.javaMethods.length) {
    const strip = OFFSET_STRIP.replace('%s', 'j')
    ors.push(
      `len(list_filter(coalesce(java_stack, []), ` +
        `j -> ${strip} IN (${tt.javaMethods.map(() => '?').join(', ')}))) > 0`,
    )
    params.push(...tt.javaMethods)
  }
  return ors.length ? `(${ors.join(' OR ')})` : 'FALSE'
}

// Translate a Filter into a parameterised SQL WHERE fragment over the `ev`
// table. User text is always bound (positional `?`), never interpolated, so a
// filter string cannot inject SQL. All present fields AND together; an empty
// filter is `TRUE`.
export function filterToSql(f: Filter): { where: string; params: unknown[] } {
  const clauses: string[] = []
  const params: unknown[] = []

  if (f.tagged || f.tagName) {
    const tt = f.tagTargets ?? { syscalls: [], natFrames: [], javaMethods: [] }
    const pred = tagPredicate(tt, params)
    clauses.push(f.tagged === 'no' ? `NOT ${pred}` : pred)
  }
  if (f.syscall) {
    clauses.push('syscall ILIKE ?')
    params.push(`%${f.syscall}%`)
  }
  if (f.module) {
    clauses.push('module ILIKE ?')
    params.push(`%${f.module}%`)
  }
  if (f.symbol) {
    clauses.push('symbol ILIKE ?')
    params.push(`%${f.symbol}%`)
  }
  if (f.id !== undefined) {
    if (f.idMax !== undefined) {
      clauses.push('id BETWEEN ? AND ?')
      params.push(f.id, f.idMax)
    } else {
      clauses.push('id = ?')
      params.push(f.id)
    }
  }
  if (f.javaMethod) {
    clauses.push('len(list_filter(coalesce(java_stack, []), x -> x ILIKE ?)) > 0')
    params.push(`%${f.javaMethod}%`)
  }
  if (f.stackSymbol) {
    clauses.push('len(list_filter(list_transform(backtrace, b -> b.symbol), s -> s ILIKE ?)) > 0')
    params.push(`%${f.stackSymbol}%`)
  }
  if (f.tid !== undefined) {
    clauses.push('tid = ?')
    params.push(f.tid)
  }
  if (f.hasJavaStack !== undefined) {
    const nonEmpty = '(java_stack IS NOT NULL AND len(java_stack) > 0)'
    clauses.push(f.hasJavaStack ? nonEmpty : `NOT ${nonEmpty}`)
  }
  if (f.library) {
    // Any backtrace frame whose parsed module (offset stripped, part before the
    // first '!', bare-address frames excluded) matches the substring.
    clauses.push(
      "len(list_filter(list_transform(backtrace, b -> b.symbol), " +
        "s -> NOT (starts_with(s, '0x') AND NOT contains(s, '!')) " +
        "AND split_part(regexp_replace(s, '\\+0x[0-9a-fA-F]+$', ''), '!', 1) ILIKE ?)) > 0",
    )
    params.push(`%${f.library}%`)
  }
  if (f.text) {
    const m = matchParts('ILIKE', '')
    clauses.push(`(${m.syscall} OR ${m.stack} OR ${m.args})`)
    const like = `%${f.text}%`
    params.push(like, like, like, like, like, like, like, like, like, like)
  }

  return { where: clauses.length ? clauses.join(' AND ') : 'TRUE', params }
}

/** Search popup (Ctrl+F): a literal substring match, separate from the funnel Filter. */
export type SearchScope = 'all' | 'syscall' | 'args' | 'stack'
export interface Search { text: string; caseSensitive?: boolean; scope?: SearchScope }

/** Escape LIKE metacharacters so the text is matched literally (pair with ESCAPE '\\'). */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c)
}

/** The seven string expressions the args scope searches, in placeholder order. */
const ARG_FIELDS = [
  "coalesce(array_to_string(args, ' '), '')",
  "coalesce(array_to_string(map_values(string_args), ' '), '')",
  "coalesce(array_to_string(map_values(fd_args), ' '), '')",
  "coalesce(array_to_string(map_values(decoded_args), ' '), '')",
  "coalesce(array_to_string(map_values(sock_args), ' '), '')",
  "coalesce(array_to_string(map_values(out_args), ' '), '')",
  "coalesce(sock_addr, '')",
]

/**
 * Shared field list for text matching. Placeholder order: syscall (1), stack (2:
 * java_stack, backtrace), args (7), then fn (1, search only). `esc` is appended to
 * every LIKE/ILIKE: '' for the funnel, an ESCAPE clause for search.
 */
function matchParts(op: 'ILIKE' | 'LIKE', esc: string): { syscall: string; stack: string; args: string; fn: string } {
  const o = `${op} ?${esc}`
  return {
    syscall: `syscall ${o}`,
    stack:
      `len(list_filter(coalesce(java_stack, []), x -> x ${o})) > 0 ` +
      `OR len(list_filter(list_transform(backtrace, b -> b.symbol), s -> s ${o})) > 0`,
    args: ARG_FIELDS.map((f) => `${f} ${o}`).join(' OR '),
    fn: `coalesce(module || '!' || symbol, '') ${o}`,
  }
}

/** Upper bound on search text length; longer input is truncated (MCP-reachable). */
export const MAX_SEARCH_LEN = 1024

const SEARCH_ESCAPE = " ESCAPE '\\'"

const SCOPES: readonly SearchScope[] = ['all', 'syscall', 'args', 'stack']

/** Normalised search, or null for no search (malformed input counts as none). */
function normalizeSearch(s: unknown): { raw: string; like: string; op: 'ILIKE' | 'LIKE'; scope: SearchScope } | null {
  if (!s || typeof s !== 'object') return null
  const { text, caseSensitive, scope } = s as { text?: unknown; caseSensitive?: unknown; scope?: unknown }
  if (typeof text !== 'string') return null
  const trimmed = text.trim().slice(0, MAX_SEARCH_LEN)
  if (!trimmed) return null
  return {
    raw: trimmed,
    like: `%${escapeLike(trimmed)}%`,
    op: caseSensitive === true ? 'LIKE' : 'ILIKE',
    scope: SCOPES.includes(scope as SearchScope) ? (scope as SearchScope) : 'all',
  }
}

export function searchToSql(s?: Search): { where: string; params: unknown[] } {
  const n = normalizeSearch(s)
  if (!n) return { where: 'TRUE', params: [] }
  const m = matchParts(n.op, SEARCH_ESCAPE)
  const [parts, count] =
    n.scope === 'syscall' ? [[m.syscall, m.fn], 2]
    : n.scope === 'args' ? [[m.args], 7]
    : n.scope === 'stack' ? [[m.stack], 2]
    : [[m.syscall, m.stack, m.args, m.fn], 11]
  return {
    where: `(${(parts as string[]).join(' OR ')})`,
    params: Array(count as number).fill(n.like),
  }
}

/**
 * Per-row match descriptor: which part matched first (syscall, fn, args, stack) and a
 * snippet of it capped at 512 chars. Null when there is no search. Placeholders are
 * all the same bound LIKE text, so params is just that text repeated per `?`.
 */
export function searchMatchSql(s?: Search): { select: string; params: unknown[] } | null {
  const n = normalizeSearch(s)
  if (!n) return null
  const o = `${n.op} ?${SEARCH_ESCAPE}`
  const m = matchParts(n.op, SEARCH_ESCAPE)
  const stackSnippet =
    `coalesce(list_filter(coalesce(java_stack, []), x -> x ${o})[1], ` +
    `list_filter(list_transform(backtrace, b -> b.symbol), s -> s ${o})[1])`
  const sc = n.scope
  const count = (t: string): number => (t.match(/\?/g) ?? []).length
  const where: string[] = []
  const snip: { sql: string; params: unknown[] }[] = []
  const like = (sql: string): void => { snip.push({ sql, params: Array(count(sql)).fill(n.like) }) }
  if (sc === 'all' || sc === 'syscall') {
    where.push(`WHEN ${m.syscall} THEN 'syscall'`)
    like(`WHEN ${m.syscall} THEN left(syscall, 512)`)
    where.push(`WHEN ${m.fn} THEN 'fn'`)
    like(`WHEN ${m.fn} THEN left(module || '!' || symbol, 512)`)
  }
  if (sc === 'all' || sc === 'args') {
    where.push(`WHEN (${m.args}) THEN 'args'`)
    // Window the snippet around the match so a hit past char 512 stays visible.
    const at = n.op === 'LIKE' ? 'strpos(F, ?)' : 'strpos(lower(F), lower(?))'
    for (const f of ARG_FIELDS) {
      snip.push({
        sql: `WHEN ${f} ${o} THEN substr(${f}, greatest(1, ${at.replace('F', f)} - 64), 512)`,
        params: [n.like, n.raw],
      })
    }
  }
  if (sc === 'all' || sc === 'stack') {
    where.push(`WHEN (${m.stack}) THEN 'stack'`)
    like(`WHEN (${m.stack}) THEN left(${stackSnippet}, 512)`)
  }
  const whereSql = `CASE ${where.join(' ')} END AS hitWhere`
  const select = `${whereSql}, CASE ${snip.map((x) => x.sql).join(' ')} END AS snippet`
  return {
    select,
    params: [...Array(count(whereSql)).fill(n.like), ...snip.flatMap((x) => x.params)],
  }
}
