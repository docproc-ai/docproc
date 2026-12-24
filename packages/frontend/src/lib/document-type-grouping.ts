import { normalizeTags } from '@docproc/backend/src/lib/tags'

export type TypeSort = 'name' | 'updated' | 'review'

export interface TypeListSearch {
  q: string
  tags: string[]
  sort: TypeSort
}

export interface GroupableType {
  name: string
  slug: string
  category?: string | null
  tags: string[]
  updatedAt: string | null
  statusCounts: { processed: number }
}

export interface TypeGroup<T> {
  key: string
  label: string
  items: T[]
}

const NONE_KEY = '\u0000none'
const SORTS: TypeSort[] = ['name', 'updated', 'review']

const asString = (v: unknown): string =>
  typeof v === 'string' ? v : v == null ? '' : String(v)

export function parseTypeListSearch(
  search: Record<string, unknown>,
): TypeListSearch {
  const sort = asString(search.sort) as TypeSort
  return {
    q: asString(search.q),
    tags: normalizeTags(asString(search.tags).split(',')),
    sort: SORTS.includes(sort) ? sort : 'name',
  }
}

const cmpName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: 'base' })

/** Most common spelling per lower-cased category; ties go to the alphabetical first. */
function spellings(types: GroupableType[]): Map<string, string> {
  const counts = new Map<string, Map<string, number>>()
  for (const type of types) {
    const cat = type.category?.trim()
    if (!cat) continue
    const key = cat.toLowerCase()
    const m = counts.get(key) ?? new Map<string, number>()
    m.set(cat, (m.get(cat) ?? 0) + 1)
    counts.set(key, m)
  }
  const out = new Map<string, string>()
  for (const [key, m] of counts) {
    const best = [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    out.set(key, best[0][0])
  }
  return out
}

export function allCategories(types: GroupableType[]): string[] {
  return [...spellings(types).values()].sort(cmpName)
}

export function allTags(types: GroupableType[]): string[] {
  return [...new Set(types.flatMap((t) => t.tags))].sort()
}

export function collapseKey(groupKey: string): string {
  return `docproc.collapsed:${groupKey}`
}

function compare(sort: TypeSort) {
  return (a: GroupableType, b: GroupableType): number => {
    if (sort === 'updated') {
      if (a.updatedAt !== b.updatedAt) {
        if (a.updatedAt == null) return 1
        if (b.updatedAt == null) return -1
        const d = Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
        if (d) return d
      }
    } else if (sort === 'review') {
      const d = b.statusCounts.processed - a.statusCounts.processed
      if (d) return d
    }
    return cmpName(a.name, b.name)
  }
}

export function groupDocumentTypes<T extends GroupableType>(
  types: T[],
  s: TypeListSearch,
): { grouped: boolean; groups: TypeGroup<T>[] } {
  const labels = spellings(types)
  const grouped = labels.size > 0
  const q = s.q.trim().toLowerCase()
  const filtering = q !== '' || s.tags.length > 0

  const kept = types.filter(
    (t) =>
      (!q ||
        t.name.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q)) &&
      s.tags.every((tag) => t.tags.includes(tag)),
  )

  const byKey = new Map<string, T[]>()
  for (const t of kept) {
    const key =
      grouped && t.category?.trim() ? t.category.trim().toLowerCase() : NONE_KEY
    byKey.set(key, [...(byKey.get(key) ?? []), t])
  }

  const cmp = compare(s.sort)
  const keys = grouped
    ? [...labels.keys()]
        .sort((a, b) =>
          cmpName(labels.get(a) as string, labels.get(b) as string),
        )
        .concat(NONE_KEY)
    : [NONE_KEY]

  const groups = keys
    .map((key) => ({
      key,
      label: key === NONE_KEY ? 'Uncategorized' : (labels.get(key) as string),
      items: (byKey.get(key) ?? []).sort(cmp),
    }))
    .filter((g) => g.items.length > 0 || (!grouped && !filtering))
  return { grouped, groups }
}
