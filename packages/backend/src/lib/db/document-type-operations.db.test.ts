/**
 * Category and tag handling in document type create/update against a real
 * Postgres. Opt-in: set TEST_DATABASE_URL to a migrated database.
 */
import { randomUUID } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'

const TEST_DB = process.env.TEST_DATABASE_URL

vi.mock('../../db', async () => {
  const { drizzle } = await import('drizzle-orm/postgres-js')
  const postgres = (await import('postgres')).default
  const schema = await import('../../db/schema')
  const url = process.env.TEST_DATABASE_URL
  const client = postgres(url ?? 'postgres://unused@127.0.0.1:1/x', {
    max: 10,
    onnotice: () => {},
  })
  const db = drizzle({ client, schema })
  // drizzle's postgres-js driver leaves json params unserialized (Bun's SQL
  // driver, used in production, serializes them); do it here for the test.
  const serializers = (
    client as unknown as { options: { serializers: Record<string, unknown> } }
  ).options.serializers
  serializers['114'] = (v: unknown) => JSON.stringify(v)
  return { db, schema, client }
})

import * as dbModule from '../../db'
import { documentType } from '../../db/schema/app'
import {
  createDocumentType,
  getDocumentType,
  updateDocumentType,
} from './document-type-operations'

const { db } = dbModule
const client = (dbModule as unknown as { client: { end: () => Promise<void> } })
  .client

describe.skipIf(!TEST_DB)('document type category and tags', () => {
  const run = randomUUID().slice(0, 8)
  const created: string[] = []
  // Unique per run so categories never collide with other data in the DB.
  const cat = (s: string) => `${s}${run}`
  const make = async (
    name: string,
    extra: { category?: string | null; tags?: string[] } = {},
  ) => {
    const t = await createDocumentType({
      name: `${name}-${run}`,
      schema: {},
      ...extra,
    })
    created.push(t.id)
    return t
  }

  afterAll(async () => {
    if (created.length)
      await db.delete(documentType).where(inArray(documentType.id, created))
    await client.end()
  })

  it('round-trips normalized tags through create and update', async () => {
    const t = await make('T1', { tags: ['Finance', 'a,b', 'finance'] })
    expect(t.tags).toEqual(['finance', 'a', 'b'])
    const u = await updateDocumentType(t.id, { tags: ['HR'] })
    expect(u?.tags).toEqual(['hr'])
    const same = await updateDocumentType(t.id, { name: `T1b-${run}` })
    expect(same?.tags).toEqual(['hr'])
  })

  it('defaults to no tags and no category', async () => {
    const t = await make('Plain')
    expect(t.tags).toEqual([])
    expect(t.category).toBeNull()
  })

  it('reuses the most common existing category spelling', async () => {
    const a = await make('A', { category: cat('Accounting') })
    const a2 = await make('A2', { category: cat('Accounting') })
    const a3 = await make('A3', { category: cat('Accounting') })
    // Diverging spellings can only come from legacy rows, so set them directly.
    await db
      .update(documentType)
      .set({ category: cat('ACCOUNTING') })
      .where(inArray(documentType.id, [a2.id, a3.id]))
    expect((await getDocumentType(a.id))?.category).toBe(cat('Accounting'))
    const b = await make('B', { category: `${cat('accounting')} ` })
    expect(b.category).toBe(cat('ACCOUNTING'))
  })

  it('re-cases the whole category when a type changes only its case', async () => {
    const a = await make('R1', { category: cat('Payroll') })
    const b = await make('R2', { category: cat('Payroll') })
    await updateDocumentType(a.id, { category: cat('PAYROLL') })
    expect((await getDocumentType(b.id))?.category).toBe(cat('PAYROLL'))
  })

  it('clears category with null, "" and "Uncategorized"', async () => {
    for (const clear of [null, '', 'Uncategorized']) {
      const t = await make('C', { category: cat('Legal') })
      const u = await updateDocumentType(t.id, { category: clear })
      expect(u?.category).toBeNull()
    }
  })

  it('leaves category unchanged when omitted from an update', async () => {
    const t = await make('K', { category: cat('Keep') })
    const u = await updateDocumentType(t.id, { name: `K2-${run}` })
    expect(u?.category).toBe(cat('Keep'))
  })

  it('rejects 21 tags with ServiceError invalid', async () => {
    await expect(
      createDocumentType({
        name: `X-${run}`,
        schema: {},
        tags: Array.from({ length: 21 }, (_, i) => `t${i}`),
      }),
    ).rejects.toMatchObject({ name: 'ServiceError', code: 'invalid' })
  })

  it('rejects an over-long category on update', async () => {
    const t = await make('L')
    await expect(
      updateDocumentType(t.id, { category: 'x'.repeat(61) }),
    ).rejects.toMatchObject({ name: 'ServiceError', code: 'invalid' })
  })
})
