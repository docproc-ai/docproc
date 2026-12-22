/**
 * Conditional status transitions and processing-marker primitives against a
 * real Postgres. Opt-in: set TEST_DATABASE_URL to a migrated database.
 */
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const TEST_DB = process.env.TEST_DATABASE_URL

// The app's db module uses Bun's SQL driver; under vitest (Node) the same
// schema runs on postgres-js instead.
vi.mock('../../db', async () => {
  const { drizzle } = await import('drizzle-orm/postgres-js')
  const postgres = (await import('postgres')).default
  const schema = await import('../../db/schema')
  const url = process.env.TEST_DATABASE_URL
  const client = postgres(url ?? 'postgres://unused@127.0.0.1:1/x', {
    max: 10,
    onnotice: () => {},
  })
  return { db: drizzle({ client, schema }), schema, client }
})

vi.mock('../webhooks', () => ({
  triggerWebhook: vi.fn(),
  triggerWebhookAsync: vi.fn(),
}))

import * as dbModule from '../../db'
import { document, documentType } from '../../db/schema/app'
import { updateDocumentWithWebhooks } from '../../services/documents'
import { ServiceError } from '../../services/errors'
import {
  cancelProcessing,
  claimForProcessing,
  isProcessingActive,
  PROCESSING_STALE_MS,
  releaseRun,
  saveRunResult,
  transitionDocument,
} from './document-status'

const { db } = dbModule
const client = (
  dbModule as unknown as {
    client: {
      end: () => Promise<void>
      unsafe: (q: string, args: unknown[]) => Promise<{ id: string }[]>
    }
  }
).client

describe.skipIf(!TEST_DB)('document status primitives (Postgres)', () => {
  const suffix = randomUUID().slice(0, 8)
  let typeId = ''

  beforeAll(async () => {
    const [t] = await client.unsafe(
      `insert into document_type (name, slug, schema)
       values ($1, $2, '{"type":"object"}'::json) returning id`,
      [`DS ${suffix}`, `ds-${suffix}`],
    )
    typeId = t.id
  })

  afterAll(async () => {
    if (typeId) {
      await db.delete(document).where(eq(document.documentTypeId, typeId))
      await db.delete(documentType).where(eq(documentType.id, typeId))
    }
    await client.end()
  })

  const newDoc = async (status: 'pending' | 'processed' | 'approved') => {
    const [d] = await db
      .insert(document)
      .values({
        documentTypeId: typeId,
        filename: 'a.pdf',
        storagePath: `test/${randomUUID()}`,
        status,
      })
      .returning({ id: document.id })
    return d.id
  }
  const load = async (id: string) =>
    (await db.select().from(document).where(eq(document.id, id)))[0]

  it('claim then saveRunResult with the returned runId saves and clears the marker', async () => {
    const id = await newDoc('pending')
    const { runId } = await claimForProcessing(id)
    expect((await load(id)).processingRunId).toBe(runId)
    const res = await saveRunResult(id, runId, {
      status: 'processed',
      rejectionReason: 'note',
    })
    expect(res.changed).toBe(true)
    const row = await load(id)
    expect(row.status).toBe('processed')
    expect(row.processingRunId).toBeNull()
    expect(row.processingStartedAt).toBeNull()
  })

  it('two concurrent approvals change exactly one', async () => {
    const id = await newDoc('processed')
    const results = await Promise.all([
      transitionDocument(id, { statusNot: 'approved' }, { status: 'approved' }),
      transitionDocument(id, { statusNot: 'approved' }, { status: 'approved' }),
    ])
    expect(results.filter((r) => r.changed)).toHaveLength(1)
    expect((await load(id)).status).toBe('approved')
  })

  it('statusIs guard only matches the expected status', async () => {
    const id = await newDoc('processed')
    const miss = await transitionDocument(
      id,
      { statusIs: 'pending' },
      { status: 'rejected' },
    )
    expect(miss.changed).toBe(false)
    expect(miss.document?.status).toBe('processed')
  })

  it('approve via transitionDocument with clearMarker nulls the marker', async () => {
    const id = await newDoc('processed')
    await claimForProcessing(id)
    const res = await transitionDocument(
      id,
      { statusNot: 'approved' },
      { status: 'approved', clearMarker: true },
    )
    expect(res.changed).toBe(true)
    const row = await load(id)
    expect(row.processingRunId).toBeNull()
    expect(row.processingStartedAt).toBeNull()
  })

  it('saveRunResult after approval does not change anything', async () => {
    const id = await newDoc('pending')
    const { runId } = await claimForProcessing(id)
    await db
      .update(document)
      .set({ status: 'approved' })
      .where(eq(document.id, id))
    const res = await saveRunResult(id, runId, { status: 'processed' })
    expect(res.changed).toBe(false)
    expect((await load(id)).status).toBe('approved')
  })

  it('saveRunResult after cancelProcessing does not change anything', async () => {
    const id = await newDoc('pending')
    const { runId } = await claimForProcessing(id)
    const cancelled = await cancelProcessing(id)
    expect(cancelled.previousRunId).toBe(runId)
    expect(cancelled.document?.processingRunId).toBeNull()
    const res = await saveRunResult(id, runId, { status: 'processed' })
    expect(res.changed).toBe(false)
    expect((await load(id)).status).toBe('pending')
  })

  it('a human reject mid-run cancels it: the late saveRunResult is discarded', async () => {
    const id = await newDoc('processed')
    const { runId } = await claimForProcessing(id)
    const rejected = await updateDocumentWithWebhooks(await load(id), {
      status: 'rejected',
    })
    expect(rejected.changed).toBe(true)
    expect(rejected.document?.processingRunId).toBeNull()
    const res = await saveRunResult(id, runId, { status: 'processed' })
    expect(res.changed).toBe(false)
    expect((await load(id)).status).toBe('rejected')
  })

  it('saveRunResult with a stale runId after a re-claim is rejected', async () => {
    const id = await newDoc('pending')
    const first = await claimForProcessing(id)
    await db.execute(
      sql`update document set processing_started_at = now() - interval '11 minutes' where id = ${id}`,
    )
    const second = await claimForProcessing(id)
    expect(second.runId).not.toBe(first.runId)
    const res = await saveRunResult(id, first.runId, { status: 'processed' })
    expect(res.changed).toBe(false)
    expect((await load(id)).processingRunId).toBe(second.runId)
  })

  it('claim on approved conflicts and mentions unapprove', async () => {
    const id = await newDoc('approved')
    await expect(claimForProcessing(id)).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('unapprove'),
    })
  })

  it('claim on a missing document is not_found', async () => {
    await expect(claimForProcessing(randomUUID())).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('claim on a fresh marker conflicts; on a stale marker succeeds', async () => {
    const id = await newDoc('pending')
    const first = await claimForProcessing(id)
    const err = await claimForProcessing(id).catch((e) => e)
    expect(err).toBeInstanceOf(ServiceError)
    expect(err.code).toBe('conflict')
    expect(err.message).toContain('already running')

    await db.execute(
      sql`update document set processing_started_at = now() - interval '11 minutes' where id = ${id}`,
    )
    const again = await claimForProcessing(id)
    expect(again.runId).not.toBe(first.runId)
    expect(PROCESSING_STALE_MS).toBe(600_000)
  })

  it('claim with unapprove reopens an approved doc, and is a no-op flag otherwise', async () => {
    const approved = await newDoc('approved')
    const a = await claimForProcessing(approved, { unapprove: true })
    expect(a.unapproved).toBe(true)
    expect(a.document.status).toBe('processed')
    expect((await load(approved)).processingRunId).toBe(a.runId)

    const processed = await newDoc('processed')
    const b = await claimForProcessing(processed, { unapprove: true })
    expect(b.unapproved).toBe(false)
    expect(b.document.status).toBe('processed')
  })

  it('releaseRun with an old runId does not clear a newer marker', async () => {
    const id = await newDoc('pending')
    const first = await claimForProcessing(id)
    await db.execute(
      sql`update document set processing_started_at = now() - interval '11 minutes' where id = ${id}`,
    )
    const second = await claimForProcessing(id)
    await releaseRun(id, first.runId)
    expect((await load(id)).processingRunId).toBe(second.runId)
    await releaseRun(id, second.runId)
    expect((await load(id)).processingRunId).toBeNull()
  })

  it('two concurrent claims: exactly one wins, the other conflicts', async () => {
    const id = await newDoc('pending')
    const results = await Promise.allSettled([
      claimForProcessing(id),
      claimForProcessing(id),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((r) => r.status === 'rejected') as
      | PromiseRejectedResult
      | undefined
    expect(rejected?.reason.code).toBe('conflict')
    expect(rejected?.reason.message).toContain('already running')
  })

  it('unapprove on an approved doc with a fresh marker conflicts', async () => {
    const id = await newDoc('approved')
    await db.execute(
      sql`update document set processing_run_id = gen_random_uuid(), processing_started_at = now() where id = ${id}`,
    )
    const err = await claimForProcessing(id, { unapprove: true }).catch(
      (e) => e,
    )
    expect(err.code).toBe('conflict')
    expect(err.message).toContain('already running')
    expect((await load(id)).status).toBe('approved')
  })

  it('a NULL-status document can be claimed and its result saved', async () => {
    const id = await newDoc('pending')
    await db.execute(sql`update document set status = null where id = ${id}`)
    const { runId } = await claimForProcessing(id)
    const res = await saveRunResult(id, runId, { status: 'processed' })
    expect(res.changed).toBe(true)
    expect((await load(id)).status).toBe('processed')
    const id2 = await newDoc('pending')
    await db.execute(sql`update document set status = null where id = ${id2}`)
    const t = await transitionDocument(
      id2,
      { statusNot: 'approved' },
      { status: 'approved' },
    )
    expect(t.changed).toBe(true)
  })

  it('isProcessingActive reflects marker freshness', () => {
    const now = new Date('2026-01-01T00:20:00Z')
    expect(isProcessingActive({ processingStartedAt: null }, now)).toBe(false)
    expect(
      isProcessingActive(
        { processingStartedAt: new Date('2026-01-01T00:15:00Z') },
        now,
      ),
    ).toBe(true)
    expect(
      isProcessingActive(
        { processingStartedAt: new Date('2026-01-01T00:05:00Z') },
        now,
      ),
    ).toBe(false)
  })
})
