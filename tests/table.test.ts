// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { renderTable, markMatches } from '../src/renderer/table'
import type { TableRow } from '@shared/table'

const row: TableRow = {
  id: 9, tid: 237, engine: 'syscall', syscall: 'faccessat', retval: -2, hasJava: true,
  topJava: 'FileCheck.exists', topNative: 'libsentinel.so!chk+0x40', arg: '/data/app/base.apk',
}

const funcRow: TableRow = {
  id: 41, tid: 23, engine: 'func', syscall: '', retval: -1, hasJava: false,
  topJava: null, topNative: null, arg: '-', fn: 'libsentinel.so!mapsScan',
  caller: 'libsentinel.so!checkRoot+0x8', elapsed: 5400,
}
const nativeOnly: TableRow = {
  id: 2, tid: 9, engine: 'syscall', syscall: 'read', retval: 0, hasJava: false,
  topJava: null, topNative: 'libc.so!read+0x8', arg: 'fd=3',
}

beforeEach(() => {
  document.body.innerHTML = '<div id="table"><div class="table-scroll"></div></div>'
})

describe('renderTable', () => {
  it('renders exactly the requested columns in order', () => {
    renderTable([row], ['id', 'syscall', 'arg'], () => {})
    const heads = [...document.querySelectorAll('#table th')].map(th => th.textContent)
    expect(heads).toEqual(['id', 'syscall', 'args'])
  })

  it('args + tags cells render, and each row carries data-row-id', () => {
    renderTable([row], ['arg', 'tags'], () => {}, () => 'RASP')
    const tds = [...document.querySelectorAll('#table td')].map(td => td.textContent)
    expect(tds).toEqual(['/data/app/base.apk', 'RASP'])
    expect(document.querySelector('#table tr[data-row-id="9"]')).not.toBeNull()
  })

  it('invokes onSelect with the row on click', () => {
    let picked: TableRow | undefined
    renderTable([row], ['id'], r => { picked = r })
    document.querySelector<HTMLElement>('#table tr[data-row-id="9"]')!.click()
    expect(picked?.id).toBe(9)
  })
})

describe('call-site cell', () => {
  it('syscall paired row shows java leaf over native leaf', () => {
    renderTable([row], ['callSite'], () => {})
    const cell = document.querySelector('#table td.col-callSite')!
    expect(cell.querySelector('.cs-java')?.textContent).toBe('exists')            // javaLeaf('FileCheck.exists')
    expect(cell.querySelector('.cs-native')?.textContent).toBe('libsentinel.so!chk') // nativeLeaf strips +0x40
    expect(cell.classList.contains('paired')).toBe(true)
  })
  it('syscall paired row shows the full original string on hover, not the leaf', () => {
    const fullRow: TableRow = {
      ...row, id: 10,
      topJava: 'dev.anubee.detector.ChecksKt.CHECK_REGISTRY',
      topNative: 'libsentinel.so!maps_iterate+0x44',
    }
    renderTable([fullRow], ['callSite'], () => {})
    const cell = document.querySelector('#table td.col-callSite')!
    const javaEl = cell.querySelector('.cs-java')!
    const nativeEl = cell.querySelector('.cs-native')!
    expect(javaEl.textContent).toBe('CHECK_REGISTRY')
    expect(javaEl.getAttribute('title')).toBe('dev.anubee.detector.ChecksKt.CHECK_REGISTRY')
    expect(nativeEl.textContent).toBe('libsentinel.so!maps_iterate')
    expect(nativeEl.getAttribute('title')).toBe('libsentinel.so!maps_iterate+0x44')
  })
  it('native-only row shows a single native line, not paired', () => {
    renderTable([nativeOnly], ['callSite'], () => {})
    const cell = document.querySelector('#table td.col-callSite')!
    expect(cell.classList.contains('paired')).toBe(false)
    expect(cell.querySelector('.cs-native')?.textContent).toBe('libc.so!read')
    expect(cell.querySelector('.cs-java')).toBeNull()
  })
  it('no-backtrace row shows the empty marker', () => {
    const bare: TableRow = { ...nativeOnly, id: 3, topNative: null }
    renderTable([bare], ['callSite'], () => {})
    expect(document.querySelector('#table td.col-callSite .cs-none')?.textContent).toContain('no backtrace')
  })
  it('funcs row stacks function over caller', () => {
    renderTable([funcRow], ['callSite'], () => {})
    const cell = document.querySelector('#table td.col-callSite')!
    expect(cell.querySelector('.cs-fn')?.textContent).toBe('libsentinel.so!mapsScan')
    expect(cell.querySelector('.cs-caller')?.textContent).toBe('libsentinel.so!checkRoot')
  })
})

describe('funcs numeric cells', () => {
  it('negative retval gets the neg class', () => {
    renderTable([funcRow], ['retval'], () => {})
    expect(document.querySelector('#table td.col-retval .neg')).not.toBeNull()
  })
  it('unpaired call (null retval/elapsed) shows em-dash, no bar', () => {
    const unpaired: TableRow = { ...funcRow, id: 42, retval: null, elapsed: null }
    renderTable([unpaired], ['retval', 'elapsed'], () => {})
    expect(document.querySelector('#table td.col-elapsed .bar')).toBeNull()
    expect(document.querySelector('#table td.col-elapsed')?.textContent).toContain('—')
  })
  it('elapsed renders a bar scaled to elapsedMax', () => {
    renderTable([funcRow], ['elapsed'], () => {}, () => '', 5400)
    const bar = document.querySelector('#table td.col-elapsed .bar') as HTMLElement
    expect(bar.style.width).toBe('100%')
  })
})

describe('tag chips', () => {
  it('renders each tag as a chip element, not comma text', () => {
    // Real badgeText() output is bracketed, e.g. "[root,hook]" - feed that shape
    // so a regression to naive comma-splitting (which would leave "[root" /
    // "hook]" and produce classes that match no CSS rule) is caught here.
    renderTable([row], ['tags'], () => {}, () => '[root,hook]')
    const chips = [...document.querySelectorAll('#table td.col-tags .cat-chip')]
    expect(chips.length).toBe(2)
    expect(chips.map(c => c.textContent)).toEqual(['ROOT', 'HOOK'])
    expect(chips[0].classList.contains('cat-root')).toBe(true)
    expect(chips[1].classList.contains('cat-hook')).toBe(true)
  })
})

describe('table search marking', () => {
  const maps: TableRow = { ...nativeOnly, id: 5, arg: '/proc/self/maps' }
  it('marks matches in visible cells without changing their text', () => {
    renderTable([maps], ['id', 'arg'], () => {}, undefined, 0, { text: 'maps' })
    const td = document.querySelector('td.col-arg')!
    expect(td.querySelector('mark')!.textContent).toBe('maps')
    expect(td.textContent).toBe('/proc/self/maps')
  })
  it('is case-insensitive unless caseSensitive', () => {
    renderTable([maps], ['arg'], () => {}, undefined, 0, { text: 'MAPS' })
    expect(document.querySelectorAll('mark')).toHaveLength(1)
    renderTable([maps], ['arg'], () => {}, undefined, 0, { text: 'MAPS', caseSensitive: true })
    expect(document.querySelectorAll('mark')).toHaveLength(0)
  })
  it('marks every occurrence and never parses trace text as HTML', () => {
    const el = document.createElement('div'); el.textContent = '<b>banana</b>'
    expect(markMatches(el, 'an', false)).toBe(2)
    expect(el.querySelector('b')).toBeNull()
    expect(el.textContent).toBe('<b>banana</b>')
  })
  it('treats regex metacharacters literally and does not throw', () => {
    const el = document.createElement('div'); el.textContent = 'xa.*(b-yab'
    expect(markMatches(el, 'a.*(b', false)).toBe(1)
    expect([...el.querySelectorAll('mark')].map(m => m.textContent)).toEqual(['a.*(b'])
    expect(el.textContent).toBe('xa.*(b-yab')
  })
  it('keeps offsets right when lowercasing would change length', () => {
    const el = document.createElement('div'); el.textContent = 'İİ maps'
    expect(markMatches(el, 'maps', false)).toBe(1)
    expect(el.querySelector('mark')!.textContent).toBe('maps')
    expect(el.textContent).toBe('İİ maps')
  })
  it('blank query marks nothing', () => {
    const el = document.createElement('div'); el.textContent = 'a b'
    expect(markMatches(el, '   ', false)).toBe(0)
    expect(el.querySelector('mark')).toBeNull()
  })
  it('tags a row whose match is only in a hidden field', () => {
    const r = { ...nativeOnly, searchHit: { stack: true, args: false } }
    renderTable([r], ['id', 'callSite', 'arg'], () => {}, undefined, 0, { text: 'scan_maps' })
    expect(document.querySelector('td.col-callSite .search-pill')!.textContent).toBe('in backtrace')
    renderTable([{ ...r, searchHit: { stack: false, args: true } }], ['id', 'arg'], () => {}, undefined, 0, { text: 'zzz' })
    expect(document.querySelector('td.col-arg .search-pill')!.textContent).toBe('in args')
  })
  it('no pill when a visible cell matched or there is no search', () => {
    const r = { ...maps, searchHit: { stack: true, args: true } }
    renderTable([r], ['callSite', 'arg'], () => {}, undefined, 0, { text: 'maps' })
    expect(document.querySelector('.search-pill')).toBeNull()
    renderTable([r], ['callSite', 'arg'], () => {})
    expect(document.querySelector('.search-pill')).toBeNull()
  })
  it('never marks unsearched columns, and still tags the hidden hit', () => {
    const r: TableRow = { ...nativeOnly, id: 9, tid: 9, searchHit: { stack: true, args: false } }
    renderTable([r], ['id', 'tid', 'callSite', 'arg'], () => {}, undefined, 0, { text: '9' })
    expect(document.querySelector('td.col-id mark')).toBeNull()
    expect(document.querySelector('td.col-tid mark')).toBeNull()
    expect(document.querySelector('td.col-callSite .search-pill')!.textContent).toBe('in backtrace')
    renderTable([{ ...r, arg: 'fd=9' }], ['id', 'arg'], () => {}, undefined, 0, { text: '9' })
    expect(document.querySelector('td.col-arg mark')!.textContent).toBe('9')
  })
})
