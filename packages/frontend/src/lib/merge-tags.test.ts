import { describe, expect, it } from 'vitest'
import { mergeTags } from './merge-tags'

describe('mergeTags', () => {
  it('adds every part of "a, b, c"', () =>
    expect(mergeTags([], ['a, b, c'])).toEqual({
      tags: ['a', 'b', 'c'],
      error: null,
    }))
  it('adds parts passed as separate entries', () =>
    expect(mergeTags(['x'], ['a', ' b '])).toEqual({
      tags: ['x', 'a', 'b'],
      error: null,
    }))
  it('dedupes against current and itself', () =>
    expect(mergeTags(['a'], ['A, b, b'])).toEqual({
      tags: ['a', 'b'],
      error: null,
    }))
  it('caps at 20 and reports it', () => {
    const current = Array.from({ length: 19 }, (_, i) => `t${i}`)
    const r = mergeTags(current, ['x, y'])
    expect(r.tags).toHaveLength(20)
    expect(r.tags[19]).toBe('x')
    expect(r.error).toMatch(/at most 20/i)
  })
  it('skips an over-long part, keeps the rest, and reports it', () => {
    const r = mergeTags([], [`a, ${'z'.repeat(41)}, b`])
    expect(r.tags).toEqual(['a', 'b'])
    expect(r.error).toMatch(/40 characters/)
  })
})
