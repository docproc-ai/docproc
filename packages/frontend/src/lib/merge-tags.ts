import {
  MAX_TAG_LENGTH,
  MAX_TAGS,
  normalizeTag,
} from '@docproc/backend/src/lib/tags'

/**
 * Adds raw typed/pasted entries (each may itself contain commas) to the current
 * tags in one step. Over-long parts are skipped and the cap is enforced; the
 * first problem found is returned as `error`.
 */
export function mergeTags(
  current: string[],
  raw: string[],
): { tags: string[]; error: string | null } {
  const tags = [...current]
  let error: string | null = null
  for (const part of raw.flatMap((r) => r.split(','))) {
    const tag = normalizeTag(part)
    if (!tag || tags.includes(tag)) continue
    if (tag.length > MAX_TAG_LENGTH) {
      error ??= `Tags can be at most ${MAX_TAG_LENGTH} characters.`
      continue
    }
    if (tags.length >= MAX_TAGS) {
      error ??= `At most ${MAX_TAGS} tags.`
      continue
    }
    tags.push(tag)
  }
  return { tags, error }
}
