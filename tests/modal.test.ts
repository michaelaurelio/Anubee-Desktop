// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { showModal, closeModal, isModalOpen } from '../src/renderer/modal'

afterEach(() => closeModal())

describe('modal', () => {
  it('opens with a title and renders content, then reports open', () => {
    showModal({ title: 'Rules', render: h => { h.textContent = 'body' } })
    expect(isModalOpen()).toBe(true)
    expect(document.querySelector('.modal-head')?.textContent).toContain('Rules')
    expect(document.querySelector('.modal-body')?.textContent).toBe('body')
  })
  it('closes on closeModal and fires onClose once', () => {
    let closed = 0
    showModal({ title: 'X', render: () => {}, onClose: () => { closed++ } })
    closeModal()
    expect(isModalOpen()).toBe(false)
    expect(document.querySelector('.modal-backdrop')).toBeNull()
    expect(closed).toBe(1)
  })
  it('opening a second modal closes the first', () => {
    let firstClosed = 0
    showModal({ title: 'A', render: () => {}, onClose: () => { firstClosed++ } })
    showModal({ title: 'B', render: () => {} })
    expect(firstClosed).toBe(1)
    expect(document.querySelectorAll('.modal-backdrop').length).toBe(1)
    expect(document.querySelector('.modal-head')?.textContent).toContain('B')
  })
  it('closeOnBackdrop false keeps it open on a backdrop mousedown; Esc still closes', () => {
    showModal({ title: 'T', render: () => {}, closeOnBackdrop: false })
    const bd = document.querySelector<HTMLElement>('.modal-backdrop')!
    bd.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(isModalOpen()).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(isModalOpen()).toBe(false)
  })
  it('className lands on the backdrop and subtitle is text', () => {
    showModal({ title: 'T', render: () => {}, className: 'x-pop', subtitle: '<b>f</b>' })
    expect(document.querySelector('.modal-backdrop')!.classList.contains('x-pop')).toBe(true)
    const sub = document.querySelector('.modal-sub')!
    expect(sub.textContent).toBe('<b>f</b>')
    expect(sub.querySelector('b')).toBeNull()
    closeModal()
  })
  it('space-separated className puts every class on the backdrop', () => {
    showModal({ title: 'T', render: () => {}, className: 'x-pop big' })
    const bd = document.querySelector('.modal-backdrop')!
    expect(bd.classList.contains('x-pop')).toBe(true)
    expect(bd.classList.contains('big')).toBe(true)
    closeModal()
  })
  it('a whitespace-only className opens the modal normally', () => {
    showModal({ title: 'T', render: () => {}, className: ' ' })
    expect(isModalOpen()).toBe(true)
    expect(document.querySelector('.modal-backdrop')).not.toBeNull()
    closeModal()
  })
})
