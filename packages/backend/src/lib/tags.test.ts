import { describe, expect, it } from 'vitest'
import {
  categoryError,
  normalizeCategory,
  normalizeTags,
  resolveCategory,
  tagsError,
} from './tags'

describe('normalizeTags', () => {
  it('lowercases, hyphenates and dedupes', () => {
    expect(
      normalizeTags(['Finance', ' Accounts  Payable ', 'finance']),
    ).toEqual(['finance', 'accounts-payable'])
  })
  it('splits on commas and drops junk', () => {
    expect(normalizeTags(['a,b', '---', ', ,', '  ', 'Foo -- Bar'])).toEqual([
      'a',
      'b',
      'foo-bar',
    ])
  })
  it('applies NFC', () => {
    expect(normalizeTags(['cafe\u0301'])).toEqual(['caf\u00e9'])
  })
})

describe('tagsError', () => {
  it('rejects a tag over 40 chars', () =>
    expect(tagsError(['x'.repeat(41)])).toBe(
      `Tag "${'x'.repeat(41)}" is longer than 40 characters`,
    ))
  it('rejects more than 20 tags', () =>
    expect(tagsError(Array.from({ length: 21 }, (_, i) => `t${i}`))).toBe(
      'A document type can have at most 20 tags',
    ))
  it('accepts 20 tags of 40 chars', () =>
    expect(
      tagsError(Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(40, 'x'))),
    ).toBeNull())
})

describe('normalizeCategory', () => {
  it('trims and collapses whitespace', () =>
    expect(normalizeCategory('  Accounts   Payable ')).toBe('Accounts Payable'))
  it('maps empty and Uncategorized to null', () => {
    expect(normalizeCategory('')).toBeNull()
    expect(normalizeCategory('   ')).toBeNull()
    expect(normalizeCategory(null)).toBeNull()
    expect(normalizeCategory('uncategorized')).toBeNull()
  })
  it('categoryError over 60 chars', () =>
    expect(categoryError('x'.repeat(61))).toBe(
      'Category is longer than 60 characters',
    ))
})

describe('resolveCategory', () => {
  it('reuses an existing spelling ignoring case', () =>
    expect(resolveCategory('accounting', null, ['Accounting', 'HR'])).toEqual({
      category: 'Accounting',
      recase: false,
    }))
  it('re-cases when only the case of its own category changes', () =>
    expect(resolveCategory('ACCOUNTING', 'Accounting', ['Accounting'])).toEqual(
      { category: 'ACCOUNTING', recase: true },
    ))
  it('keeps a new value as typed', () =>
    expect(resolveCategory('Legal', 'HR', ['HR'])).toEqual({
      category: 'Legal',
      recase: false,
    }))
  it('null stays null', () =>
    expect(resolveCategory(null, 'HR', ['HR'])).toEqual({
      category: null,
      recase: false,
    }))
  it('same value is not a recase', () =>
    expect(resolveCategory('HR', 'HR', ['HR'])).toEqual({
      category: 'HR',
      recase: false,
    }))
})
