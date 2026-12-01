import { describe, it, expect } from 'vitest'
import {
  badgeText, newManualTag, orderCategories, popupHeader, wholeNodeCategories, firstFreeCategory, tagMeta, sourceLabel,
  applyTagChange, tagProblemsMessage,
} from '../src/renderer/tag-view'
import { CATEGORIES, type Tag, type RaspCategory } from '../src/shared/project-store'

const tag = (over: Partial<Tag> = {}): Tag => ({
  target: 'sys:openat', category: 'root', source: 'manual',
  createdAt: '2026-07-06T00:00:00.000Z', ...over,
})

describe('tag-view helpers', () => {
  it('badgeText joins distinct categories', () => {
    expect(badgeText([tag(), tag({ category: 'debugger' })])).toBe('[root,debugger]')
  })
  it('badgeText collapses duplicate categories', () => {
    expect(badgeText([tag(), tag({ category: 'root' })])).toBe('[root]')
  })
  it('badgeText is empty with no tags', () => {
    expect(badgeText([])).toBe('')
  })
  it('newManualTag builds a manual tag with the given fields', () => {
    expect(newManualTag('sys:openat', 'root', 'note', 'T')).toEqual({
      target: 'sys:openat', category: 'root', note: 'note', source: 'manual', createdAt: 'T',
    })
  })
  it('newManualTag omits an empty note', () => {
    expect(newManualTag('nat:x', 'root', '', 'T')).toEqual({
      target: 'nat:x', category: 'root', source: 'manual', createdAt: 'T',
    })
  })
  it('orderCategories returns known categories deduped in fixed order', () => {
    expect(orderCategories(['hook', 'root', 'hook'])).toEqual(['root', 'hook'])
    expect(orderCategories(['custom', 'integrity', 'debugger', 'emulator']))
      .toEqual(['debugger', 'emulator', 'integrity', 'custom'])
  })
  it('orderCategories drops unknown names', () => {
    expect(orderCategories(['RASP', 'root', '<img>'])).toEqual(['root'])
    expect(orderCategories([])).toEqual([])
  })
})

describe('popupHeader', () => {
  it.each([
    ['nat:libexample.so!check_su', 'native', 'check_su', 'native · libexample.so'],
    ['nat:libexample.so', 'native', 'libexample.so', 'native'],
    ['nat:base.apk -> libexample.so', 'native', 'libexample.so', 'native · base.apk'],
    ['nat:base.apk -> libexample.so!check_su', 'native', 'check_su', 'native · base.apk -> libexample.so'],
    ['java:com.example.Sec.check', 'java', 'com.example.Sec.check', 'java'],
    ['sys:openat', 'syscall', 'openat', 'syscall'],
    ['fn:libexample.so!scan', 'func', 'libexample.so!scan', 'func'],
  ])('%s', (id, kind, title, subtitle) => {
    expect(popupHeader(id)).toEqual({ kind, title, subtitle })
  })
})

describe('tag popup helpers', () => {
  it('wholeNodeCategories counts every tag', () => {
    expect(wholeNodeCategories([tag(), tag({ category: 'hook' })])).toEqual(new Set(['root', 'hook']))
  })
  it('firstFreeCategory skips taken ones and is null when all are taken', () => {
    expect(firstFreeCategory(new Set<RaspCategory>(['root']))).toBe('debugger')
    expect(firstFreeCategory(new Set<RaspCategory>(CATEGORIES))).toBeNull()
  })
  it('tagMeta is the note', () => {
    expect(tagMeta(tag({ note: 'inline hook check' }))).toBe('inline hook check')
    expect(tagMeta(tag({ note: 'su path probe' }))).toBe('su path probe')
    expect(tagMeta(tag())).toBe('')
  })
  it('sourceLabel shows heuristic confidence', () => {
    expect(sourceLabel(tag())).toBe('manual')
    expect(sourceLabel(tag({ source: 'heuristic', confidence: 0.8234 }))).toBe('heuristic 0.82')
    expect(sourceLabel(tag({ source: 'heuristic' }))).toBe('heuristic')
  })
})

describe('applyTagChange', () => {
  it('keeps the change when the save succeeds', async () => {
    let tags: Tag[] = [tag()]
    await applyTagChange(() => tags, t => { tags = t }, t => [...t, tag({ category: 'hook' })], async () => {})
    expect(tags.map(t => t.category)).toEqual(['root', 'hook'])
  })
  it('rolls the change back and rethrows when the save fails', async () => {
    let tags: Tag[] = [tag()]
    const p = applyTagChange(() => tags, t => { tags = t }, t => [...t, tag({ category: 'hook' })],
      async () => { throw new Error('disk full') })
    await expect(p).rejects.toThrow('disk full')
    expect(tags.map(t => t.category)).toEqual(['root'])
  })
})

describe('tagProblemsMessage', () => {
  it('is null when the project file loaded cleanly', () => {
    expect(tagProblemsMessage([])).toBeNull()
    expect(tagProblemsMessage(undefined)).toBeNull()
  })
  it('lists every problem in one warn line', () => {
    expect(tagProblemsMessage(['tag[1] is malformed', 'tag[3] is malformed']))
      .toBe('Skipped in the project file: tag[1] is malformed; tag[3] is malformed')
  })
})
