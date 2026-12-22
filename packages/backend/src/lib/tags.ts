// Pure normalization for document type tags and categories. Shared by the
// backend, MCP tools and frontend form, so it must stay free of imports.

export const MAX_TAG_LENGTH = 40
export const MAX_TAGS = 20
export const MAX_CATEGORY_LENGTH = 60

/** Normalizes one tag. Commas count as whitespace. May return ''. */
export function normalizeTag(raw: string): string {
  return raw
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s,-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Splits each entry on commas, normalizes, drops empties and dedupes (first seen wins). */
export function normalizeTags(raw: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    for (const part of entry.split(',')) {
      const tag = normalizeTag(part)
      if (tag && !seen.has(tag)) {
        seen.add(tag)
        out.push(tag)
      }
    }
  }
  return out
}

/** Checks the limits on already-normalized tags. */
export function tagsError(tags: string[]): string | null {
  for (const tag of tags) {
    if (tag.length > MAX_TAG_LENGTH)
      return `Tag "${tag}" is longer than ${MAX_TAG_LENGTH} characters`
  }
  if (tags.length > MAX_TAGS)
    return `A document type can have at most ${MAX_TAGS} tags`
  return null
}

/** Trims and collapses whitespace. Empty and the reserved "Uncategorized" become null. */
export function normalizeCategory(
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null
  const value = raw.normalize('NFC').trim().replace(/\s+/g, ' ')
  if (!value || value.toLowerCase() === 'uncategorized') return null
  return value
}

export function categoryError(category: string | null): string | null {
  if (category !== null && category.length > MAX_CATEGORY_LENGTH) {
    return `Category is longer than ${MAX_CATEGORY_LENGTH} characters`
  }
  return null
}

/**
 * Picks the spelling to store. `input` is already normalized; `existing` holds the
 * distinct categories of other types. A case-only change to the type's own category
 * is a re-case (applies to every type sharing it); otherwise an existing spelling wins.
 */
export function resolveCategory(
  input: string | null,
  own: string | null,
  existing: string[],
): { category: string | null; recase: boolean } {
  if (input === null) return { category: null, recase: false }
  const lower = input.toLowerCase()
  if (own !== null && own !== input && own.toLowerCase() === lower) {
    return { category: input, recase: true }
  }
  const match = existing.find((c) => c.toLowerCase() === lower)
  return { category: match ?? input, recase: false }
}
