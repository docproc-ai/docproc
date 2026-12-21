/**
 * Race-safe document status and extraction writes. Every function is a single
 * conditional UPDATE ... WHERE ... RETURNING, so concurrent callers cannot
 * overwrite each other (e.g. a finishing extraction can't undo an approval).
 * SQL guards use the database clock (now()), never the app server's.
 */

import { randomUUID } from 'node:crypto'
import { and, eq, isNull, or, type SQL, sql } from 'drizzle-orm'
import { db } from '../../db'
import type { DocumentInsert, DocumentSelect } from '../../db/schema/app'
import { document } from '../../db/schema/app'
import { ServiceError } from '../../services/errors'
import type { DocumentStatus } from './document-operations'

/** A processing marker older than this is considered abandoned. */
export const PROCESSING_STALE_MS = 600_000

export type StatusGuard = {
  statusIs?: DocumentStatus
  statusNot?: DocumentStatus
}

type Result = { changed: boolean; document: DocumentSelect | null }

const markerIsFreeOrStale = () =>
  or(
    isNull(document.processingRunId),
    isNull(document.processingStartedAt),
    sql`${document.processingStartedAt} < now() - (${PROCESSING_STALE_MS} * interval '1 millisecond')`,
  ) as SQL

/** NULL-safe: a NULL status counts as "not approved". */
const statusNot = (s: DocumentStatus) =>
  sql`${document.status} IS DISTINCT FROM ${s}`

async function readDocument(id: string): Promise<DocumentSelect | null> {
  const [row] = await db.select().from(document).where(eq(document.id, id))
  return row ?? null
}

/**
 * Update a document only if its current status satisfies the guard. When
 * nothing matched, `document` is the current row (or null if it is missing).
 */
export async function transitionDocument(
  id: string,
  guard: StatusGuard,
  set: Partial<DocumentInsert> & { clearMarker?: boolean },
): Promise<Result> {
  const { clearMarker, ...values } = set
  const conditions: (SQL | undefined)[] = [eq(document.id, id)]
  if (guard.statusIs) conditions.push(eq(document.status, guard.statusIs))
  if (guard.statusNot) conditions.push(statusNot(guard.statusNot))

  const [row] = await db
    .update(document)
    .set(
      clearMarker
        ? { ...values, processingRunId: null, processingStartedAt: null }
        : values,
    )
    .where(and(...conditions))
    .returning()
  if (row) return { changed: true, document: row }
  return { changed: false, document: await readDocument(id) }
}

/**
 * Take the processing marker for a new run. Fails with a conflict if the
 * document is approved (unless `unapprove`, which reopens it as processed in
 * the same UPDATE) or another run holds a fresh marker.
 */
export async function claimForProcessing(
  id: string,
  opts: { unapprove?: boolean } = {},
): Promise<{ runId: string; unapproved: boolean; document: DocumentSelect }> {
  const runId = randomUUID()
  const marker = { processingRunId: runId, processingStartedAt: sql`now()` }

  const tryUnapprove = async () => {
    const [row] = await db
      .update(document)
      .set({ ...marker, status: 'processed' })
      .where(
        and(
          eq(document.id, id),
          eq(document.status, 'approved'),
          markerIsFreeOrStale(),
        ),
      )
      .returning()
    return row
  }

  if (opts.unapprove) {
    const row = await tryUnapprove()
    if (row) return { runId, unapproved: true, document: row }
  }

  const [row] = await db
    .update(document)
    .set(marker)
    .where(
      and(eq(document.id, id), statusNot('approved'), markerIsFreeOrStale()),
    )
    .returning()
  if (row) return { runId, unapproved: false, document: row }

  const current = await readDocument(id)
  if (!current) throw new ServiceError('not_found', 'Document not found')
  if (current.status === 'approved' && opts.unapprove) {
    // Approved between our two UPDATEs: retry the unapprove once.
    const row = await tryUnapprove()
    if (row) return { runId, unapproved: true, document: row }
    const again = await readDocument(id)
    if (!again) throw new ServiceError('not_found', 'Document not found')
    if (again.status !== 'approved') return claimForProcessing(id, opts)
  } else if (current.status === 'approved') {
    throw new ServiceError(
      'conflict',
      'Document is approved. Reprocess with unapprove to re-extract; downstream systems will receive document.unapproved.',
    )
  }
  throw new ServiceError(
    'conflict',
    'An extraction is already running for this document',
  )
}

/**
 * Save a run's result only while that run still owns the marker and the
 * document hasn't been approved. Clears the marker on success.
 */
export async function saveRunResult(
  id: string,
  runId: string,
  set: Partial<DocumentInsert>,
): Promise<Result> {
  const [row] = await db
    .update(document)
    .set({ ...set, processingRunId: null, processingStartedAt: null })
    .where(
      and(
        eq(document.id, id),
        statusNot('approved'),
        eq(document.processingRunId, runId),
      ),
    )
    .returning()
  if (row) return { changed: true, document: row }
  return { changed: false, document: await readDocument(id) }
}

/** Drop the marker if (and only if) this run still owns it. */
export async function releaseRun(id: string, runId: string): Promise<void> {
  await db
    .update(document)
    .set({ processingRunId: null, processingStartedAt: null })
    .where(and(eq(document.id, id), eq(document.processingRunId, runId)))
}

/** Clear any marker so the running extraction's save becomes a no-op. */
export async function cancelProcessing(
  id: string,
): Promise<{ document: DocumentSelect | null; previousRunId: string | null }> {
  // Lock the row so the run id we report is the one we actually cleared.
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({ runId: document.processingRunId })
      .from(document)
      .where(eq(document.id, id))
      .for('update')
    if (!before) return { document: null, previousRunId: null }
    const [row] = await tx
      .update(document)
      .set({ processingRunId: null, processingStartedAt: null })
      .where(eq(document.id, id))
      .returning()
    return { document: row ?? null, previousRunId: before.runId }
  })
}

/** Display helper only (server clock); guards must use SQL now(). */
export function isProcessingActive(
  doc: Pick<DocumentSelect, 'processingStartedAt'>,
  now: Date = new Date(),
): boolean {
  if (!doc.processingStartedAt) return false
  return now.getTime() - doc.processingStartedAt.getTime() < PROCESSING_STALE_MS
}
