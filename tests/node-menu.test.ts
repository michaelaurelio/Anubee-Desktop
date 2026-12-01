import { describe, it, expect } from 'vitest'
import { nodeCopyText, clampPopup } from '../src/renderer/node-menu'

describe('nodeCopyText', () => {
  it('strips the kind prefix to the bare identifier', () => {
    expect(nodeCopyText('nat:base.apk -> libsentinel.so!sentinel_check_root')).toBe('base.apk -> libsentinel.so!sentinel_check_root')
    expect(nodeCopyText('java:com.example.Sec.check')).toBe('com.example.Sec.check')
    expect(nodeCopyText('sys:openat')).toBe('openat')
  })
})

describe('clampPopup', () => {
  const view = { w: 1400, h: 900 }
  it('places the popup at the anchor when it fits', () => {
    expect(clampPopup({ x: 100, y: 100 }, { w: 340, h: 300 }, view)).toEqual({ left: 100, top: 100 })
  })
  it('moves a popup that grew past the bottom or right edge back inside with an 8px margin', () => {
    expect(clampPopup({ x: 1300, y: 800 }, { w: 340, h: 300 }, view)).toEqual({ left: 1052, top: 592 })
  })
  it('pins a popup taller than the window to the top margin', () => {
    expect(clampPopup({ x: 100, y: 500 }, { w: 340, h: 1200 }, view)).toEqual({ left: 100, top: 8 })
  })
})
