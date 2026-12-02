// The Suggestions view's right pane: one matched record, why it matched the
// rule step, its stacks with the attributed frame called out, and Open in Graph.
// Every event-derived string goes in through textContent.
import type { SyscallEvent } from '@shared/events'
import type { RetvalOp, RuleStep } from '@shared/rasp-heuristics'
import { explainStep, attributedFrame } from '@shared/rasp-explain'
import { buildStackRows } from './inspector'
import { el, highlighted, retvalText } from './suggest-evidence-pane'

export interface RecordDetailArgs {
  eventId: number
  event: SyscallEvent | undefined
  step: RuleStep | undefined      // the rule step this record satisfied
  target: string                  // the suggestion's attributed target
  hidden: string | null           // set when Open in Graph found the record filtered out
  onOpen(): void
  onClearAndOpen(): void
  onDismissNotice(): void
}

const OP: Record<RetvalOp, string> = { eq: '=', ne: '≠', lt: '<', ge: '≥' }

function check(ok: boolean): HTMLElement {
  return el('span', ok ? 'sx-ok' : 'sx-bad', ok ? '✓' : '✗')
}

function whyRow(grid: HTMLElement, key: string, label: string, ...value: (Node | string)[]): void {
  const row = el('div', 'sx-why-row')
  row.dataset.k = key
  const v = el('span', 'sx-why-v')
  v.append(...value)
  row.append(el('span', 'sx-why-k', label), v)
  grid.appendChild(row)
}

function card(title: string, body: HTMLElement): HTMLElement {
  const c = el('div', 'insp-card')
  const h = el('div', 'insp-card-h')
  h.appendChild(el('span', undefined, title))
  c.append(h, body)
  return c
}

export function renderRecordDetail(host: HTMLElement, a: RecordDetailArgs): void {
  host.innerHTML = ''
  const head = el('div', 'sx-d-head')
  const title = el('span', 'sx-d-title', `Record #${a.eventId}`)
  const open = el('button', 'btn sx-open')
  open.type = 'button'
  open.title = 'Open in Graph (Ctrl+Enter)'
  open.append(document.createTextNode('Open in Graph '), el('span', 'kbd', 'Ctrl+Enter'))
  open.onclick = () => a.onOpen()
  head.append(title, el('span', 'sx-grow'), open)
  host.appendChild(head)

  if (a.hidden !== null) {
    const n = el('div', 'sx-notice')
    n.appendChild(el('div', 'sx-notice-t', 'Hidden by the current table filter'))
    n.appendChild(el('code', 'sx-notice-f', a.hidden))
    const btns = el('div', 'sx-notice-b')
    const clear = el('button', 'btn sx-notice-clear', 'Clear filter and open')
    clear.type = 'button'
    clear.onclick = () => a.onClearAndOpen()
    const dismiss = el('button', 'btn ghost sx-notice-dismiss', 'Dismiss')
    dismiss.type = 'button'
    dismiss.onclick = () => a.onDismissNotice()
    btns.append(clear, dismiss)
    n.appendChild(btns)
    host.appendChild(n)
  }

  const e = a.event
  if (!e) {
    host.appendChild(el('div', 'sx-empty', 'This record is not in the run any more.'))
    return
  }

  // Why it matched.
  const why = el('div', 'sx-sec')
  why.appendChild(el('div', 'sx-sec-t', 'Why it matched'))
  const grid = el('div', 'sx-why')
  if (a.step) {
    const x = explainStep(a.step, e)
    whyRow(grid, 'syscall', 'syscall', `${e.syscall} `, check(x.syscallOk))
    if (a.step.op !== 'any' && a.step.value !== undefined) {
      const field = x.field ? `${x.field}${x.key !== undefined ? `[${x.key}]` : ''}` : 'value'
      const actual = el('span', 'sx-why-actual')
      if (x.value !== undefined) actual.appendChild(highlighted(x.value, x.span))
      whyRow(grid, 'match', field, `${a.step.op} ${a.step.value} `, check(x.span !== undefined), el('br'), actual)
    } else {
      whyRow(grid, 'match', 'value', 'any value (syscall alone)')
    }
    if (x.retval) {
      const got = retvalText(x.retval.actual).text || 'none'
      whyRow(grid, 'retval', 'retval', `${OP[x.retval.op]} ${x.retval.want} · got ${got} `, check(x.retval.ok))
    }
  } else {
    whyRow(grid, 'match', 'rule', 'this rule is no longer enabled')
  }
  const at = attributedFrame(e, a.target)
  const targetText = a.target.startsWith('rasp:')
    ? 'caller truncated (the app frame was cut from the stack)'
    : at === null ? 'not in this record\'s stacks (attributed at the opening step)'
      : at.stack === 'backtrace' ? `innermost app frame #${at.index}` : `java frame #${at.index}`
  whyRow(grid, 'target', 'target', targetText)
  why.appendChild(grid)
  host.appendChild(why)

  // Stacks.
  if (e.backtrace?.length) {
    host.appendChild(card('Backtrace', buildStackRows({
      lines: e.backtrace.map(f => `#${f.frame} ${f.symbol}`),
      highlight: at?.stack === 'backtrace' ? at.index : -1,
    })))
  }
  if (e.java_stack?.length) {
    host.appendChild(card('Java stack', buildStackRows({
      lines: e.java_stack.slice(),
      highlight: at?.stack === 'java' ? at.index : -1,
    })))
  }
}
