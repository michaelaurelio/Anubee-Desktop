// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { renderTable } from '../src/renderer/table'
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
    renderTable([row], ['arg', 'tags'], () => {}, () => '')
    const tds = [...document.querySelectorAll('#table td')].map(td => td.textContent)
    expect(tds).toEqual(['/data/app/base.apk', ''])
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

describe('tag dots', () => {
  const dotCats = () => [...document.querySelectorAll('#table td.col-tags .cat-dot')]
    .map(d => [...d.classList].find(c => c !== 'cat-dot'))
  it('renders one dot per category in fixed order, names in the cell title', () => {
    renderTable([row], ['tags'], () => {}, () => '[hook,debugger,integrity]')
    const td = document.querySelector('#table td.col-tags')!
    expect(dotCats()).toEqual(['cat-debugger', 'cat-integrity', 'cat-hook'])
    expect(td.getAttribute('title')).toBe('debugger, integrity, hook')
    expect(td.textContent).toBe('')
  })
  it('ignores unknown categories and leaves an untagged cell bare', () => {
    renderTable([row], ['tags'], () => {}, () => '[RASP,root,<img>]')
    expect(dotCats()).toEqual(['cat-root'])
    renderTable([row], ['tags'], () => {}, () => '')
    const td = document.querySelector('#table td.col-tags')!
    expect(dotCats()).toEqual([])
    expect(td.hasAttribute('title')).toBe(false)
  })
})
