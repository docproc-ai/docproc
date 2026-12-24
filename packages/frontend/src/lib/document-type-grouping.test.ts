import { describe, expect, it } from 'vitest'
import {
  allCategories,
  allTags,
  collapseKey,
  type GroupableType,
  groupDocumentTypes,
  parseTypeListSearch,
  type TypeListSearch,
} from './document-type-grouping'

const defaults: TypeListSearch = { q: '', tags: [], sort: 'name' }

function t(over: Partial<GroupableType> & { name: string }): GroupableType {
  return {
    slug: over.name.toLowerCase().replace(/\s+/g, '-'),
    category: null,
    tags: [],
    updatedAt: null,
    statusCounts: { processed: 0 },
    ...over,
  }
}

describe('groupDocumentTypes', () => {
  const a = t({ name: 'Alpha' })
  const b = t({ name: 'Beta' })

  it('returns one ungrouped group when no type has a category', () => {
    expect(groupDocumentTypes([a, b], defaults)).toEqual({
      grouped: false,
      groups: [{ key: '\u0000none', label: 'Uncategorized', items: [a, b] }],
    })
  })

  it('groups case-insensitively with the most common spelling, Uncategorized last', () => {
    const types = [
      t({ name: 'a', category: 'HR' }),
      t({ name: 'b', category: 'Accounting' }),
      t({ name: 'c', category: 'accounting' }),
      t({ name: 'd', category: 'Accounting' }),
      t({ name: 'e' }),
    ]
    const r = groupDocumentTypes(types, defaults)
    expect(r.grouped).toBe(true)
    expect(r.groups.map((g) => g.label)).toEqual([
      'Accounting',
      'HR',
      'Uncategorized',
    ])
    expect(r.groups[0].items).toHaveLength(3)
    expect(allCategories(types)).toEqual(['Accounting', 'HR'])
  })

  it('filters by search on name or slug across groups and hides empty groups', () => {
    const types = [
      t({ name: 'Invoice', category: 'X' }),
      t({ name: 'Other', slug: 'my-INV', category: 'Y' }),
      t({ name: 'Nope', category: 'Z' }),
    ]
    const r = groupDocumentTypes(types, { ...defaults, q: 'inv' })
    expect(r.groups.map((g) => g.label)).toEqual(['X', 'Y'])
  })

  it('keeps empty-free groups without filters and tag filter is AND', () => {
    const types = [
      t({ name: 'a', tags: ['finance', 'acme'] }),
      t({ name: 'b', tags: ['finance'] }),
    ]
    const r = groupDocumentTypes(types, {
      ...defaults,
      tags: ['finance', 'acme'],
    })
    expect(r.groups[0].items.map((i) => i.name)).toEqual(['a'])
    expect(allTags(types)).toEqual(['acme', 'finance'])
    const none = groupDocumentTypes(types, { ...defaults, tags: ['zzz'] })
    expect(none.groups).toEqual([])
  })

  it('sorts within a group: name, updated desc, review', () => {
    const x = t({
      name: 'b',
      updatedAt: '2026-01-01',
      statusCounts: { processed: 1 },
    })
    const y = t({
      name: 'A',
      updatedAt: '2026-03-01',
      statusCounts: { processed: 5 },
    })
    const z = t({ name: 'c', updatedAt: null, statusCounts: { processed: 5 } })
    const names = (sort: TypeListSearch['sort']) =>
      groupDocumentTypes([x, y, z], { ...defaults, sort }).groups[0].items.map(
        (i) => i.name,
      )
    expect(names('name')).toEqual(['A', 'b', 'c'])
    expect(names('updated')).toEqual(['A', 'b', 'c'])
    expect(names('review')).toEqual(['A', 'c', 'b'])
  })
})

describe('parseTypeListSearch', () => {
  it('tolerates bad input', () => {
    expect(parseTypeListSearch({ tags: 2024, sort: 'bogus' })).toEqual({
      q: '',
      tags: ['2024'],
      sort: 'name',
    })
    expect(parseTypeListSearch({ tags: '' })).toEqual({
      q: '',
      tags: [],
      sort: 'name',
    })
    expect(
      parseTypeListSearch({ q: 'inv', tags: 'Finance,acme', sort: 'review' }),
    ).toEqual({ q: 'inv', tags: ['finance', 'acme'], sort: 'review' })
  })
})

it('collapseKey cannot collide with a category name', () => {
  expect(collapseKey('\u0000none')).not.toBe(collapseKey('none'))
})

it('omits the Uncategorized group when every type has a category', () => {
  const r = groupDocumentTypes([t({ name: 'a', category: 'X' })], defaults)
  expect(r.groups.map((g) => g.label)).toEqual(['X'])
})
