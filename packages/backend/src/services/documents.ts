/**
 * Document services shared by the REST routes and the MCP tools.
 * Transport-agnostic: throw ServiceError, return plain data.
 */

import pLimit from 'p-limit'
import {
  createDocument,
  type DocumentSelect,
  type DocumentStatus,
  getDocument,
  type UpdateDocumentData,
} from '../lib/db/document-operations'
import {
  cancelProcessing,
  claimForProcessing,
  releaseRun,
  type StatusGuard,
  transitionDocument,
} from '../lib/db/document-status'
import type { DocumentTypeSelect } from '../lib/db/document-type-operations'
import {
  createBatch,
  createJob,
  DISCARDED_NOTE,
  getActiveJobByRunId,
  getJobsByBatchId,
  updateBatchProgress,
  updateJobStatus,
} from '../lib/db/job-operations'
import { processAndSaveDocument } from '../lib/processing'
import { triggerWebhook, triggerWebhookAsync } from '../lib/webhooks'
import {
  emitJobCompleted,
  emitJobFailed,
  emitJobStarted,
} from '../lib/websocket'
import { storage } from '../storage'
import { processBatchInBackground } from './batch'
import { ServiceError } from './errors'

export type UploadFile = { name: string; type: string; buffer: Buffer }

export type UploadResultItem = {
  filename: string
  success: boolean
  documentId?: string
  error?: string
}

export type UploadResult = {
  documentTypeId: string
  documentTypeSlug: string
  results: UploadResultItem[]
  jobIds?: string[]
  batchId?: string
  summary: { total: number; uploaded: number; failed: number }
}

const ALLOWED_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/tiff',
]

const EXT_TO_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  tiff: 'image/tiff',
  tif: 'image/tiff',
}

export async function uploadDocuments(
  docType: DocumentTypeSelect,
  files: UploadFile[],
  opts: { userId?: string; autoProcess?: boolean; model?: string },
): Promise<UploadResult> {
  const results: UploadResultItem[] = []

  for (const file of files) {
    try {
      const ext = file.name.split('.').pop()?.toLowerCase() || ''
      const mimeType = file.type || EXT_TO_MIME[ext] || ''

      if (!ALLOWED_TYPES.includes(mimeType)) {
        results.push({
          filename: file.name,
          success: false,
          error: `Unsupported file type: ${mimeType || 'unknown'}`,
        })
        continue
      }

      const storageKey = await storage.upload(file.buffer, file.name, mimeType)

      const document = await createDocument({
        documentTypeId: docType.id,
        filename: file.name,
        storagePath: storageKey,
        createdBy: opts.userId,
      })

      triggerWebhookAsync(docType.id, document, 'document.uploaded')

      results.push({
        filename: file.name,
        success: true,
        documentId: document.id,
      })
    } catch (error) {
      console.error('Failed to upload file:', file.name, error)
      results.push({
        filename: file.name,
        success: false,
        error: error instanceof Error ? error.message : 'Upload failed',
      })
    }
  }

  const successful = results.filter((r) => r.success).length
  const failed = results.filter((r) => !r.success).length

  const uploadedDocumentIds = results
    .filter((r) => r.success && r.documentId)
    .map((r) => r.documentId as string)

  let jobIds: string[] = []
  let batchId: string | undefined

  if (opts.autoProcess && uploadedDocumentIds.length > 0) {
    try {
      const { batch, jobs } = await createBatch({
        documentTypeId: docType.id,
        documentIds: uploadedDocumentIds,
        createdBy: opts.userId,
      })

      jobIds = jobs.map((j) => j.id)
      batchId = batch.id

      processBatchInBackground(
        batch.id,
        docType.id,
        uploadedDocumentIds,
        undefined,
        undefined,
        opts.model,
      )
    } catch (processError) {
      console.error('Failed to queue processing jobs:', processError)
    }
  }

  return {
    documentTypeId: docType.id,
    documentTypeSlug: docType.slug,
    results,
    ...(opts.autoProcess && jobIds.length > 0 ? { jobIds, batchId } : {}),
    summary: { total: files.length, uploaded: successful, failed },
  }
}

type WebhookEvent = 'document.approved' | 'document.unapproved'

type UpdateOutcome = {
  document: DocumentSelect | null
  changed: boolean
  event?: WebhookEvent
}

/**
 * Apply an edit through one conditional UPDATE. The status guard decides the
 * outcome, so concurrent callers can't both "win" and webhooks fire only for
 * the call that really changed the row.
 */
async function applyUpdate(
  doc: DocumentSelect,
  data: UpdateDocumentData,
): Promise<UpdateOutcome> {
  const { status, updatedBy, ...edits } = data
  const hasEdits = Object.values(edits).some((v) => v !== undefined)

  const set: Parameters<typeof transitionDocument>[2] = {
    ...edits,
    updatedAt: new Date(),
  }
  if (updatedBy !== undefined) set.updatedBy = updatedBy
  // Hand-entered data cancels any in-flight extraction.
  if (data.extractedData !== undefined) set.clearMarker = true

  if (status === undefined) {
    const { changed, document } = await transitionDocument(doc.id, {}, set)
    return { document, changed }
  }

  set.status = status
  // An explicit human status change cancels any in-flight extraction, so a
  // late result can't overwrite the reviewer's decision.
  set.clearMarker = true
  let guard: StatusGuard
  let event: WebhookEvent | undefined
  if (status === 'approved') {
    guard = { statusNot: 'approved' }
    event = 'document.approved'
  } else if (doc.status === 'approved') {
    guard = { statusIs: 'approved' }
    event = 'document.unapproved'
  } else {
    guard = { statusNot: 'approved' }
  }

  const { changed, document } = await transitionDocument(doc.id, guard, set)
  if (!changed && document && hasEdits) {
    if (document.status === status) {
      // Already in the requested status: keep the edits, no status webhook.
      const { status: _status, ...dataSet } = set
      const edit = await transitionDocument(doc.id, {}, dataSet)
      return { document: edit.document, changed: edit.changed }
    }
    throw new ServiceError(
      'conflict',
      'Document status changed while you were editing; reload and try again',
    )
  }
  return { document, changed, event: changed ? event : undefined }
}

export async function updateDocumentWithWebhooks(
  doc: DocumentSelect,
  data: UpdateDocumentData,
): Promise<{ document: DocumentSelect | null; changed: boolean }> {
  const { document, changed, event } = await applyUpdate(doc, data)
  if (event && document) {
    triggerWebhookAsync(doc.documentTypeId, document, event)
  }
  return { document, changed }
}

/**
 * Set the status of many documents with the same transition and webhook rules
 * as a single change. Returns the number of documents that actually changed.
 */
export async function bulkUpdateStatusWithWebhooks(
  ids: string[],
  status: DocumentStatus,
  userId?: string,
): Promise<number> {
  const fire: Array<{
    typeId: string
    doc: DocumentSelect
    event: WebhookEvent
  }> = []
  let changedCount = 0

  for (const id of new Set(ids)) {
    try {
      const doc = await getDocument(id)
      if (!doc) continue
      const { document, changed, event } = await applyUpdate(doc, {
        status,
        updatedBy: userId,
      })
      if (!changed) continue
      changedCount++
      if (event && document) {
        fire.push({ typeId: doc.documentTypeId, doc: document, event })
      }
    } catch (error) {
      console.error(`Bulk status update failed for document ${id}:`, error)
    }
  }

  const limit = pLimit(5)
  // Deliver in the background, at most 5 at a time; don't block the response.
  void Promise.allSettled(
    fire.map((f) => limit(() => triggerWebhook(f.typeId, f.doc, f.event))),
  ).then((results) => {
    for (const r of results) {
      if (r.status === 'rejected')
        console.error('Bulk webhook error:', r.reason)
    }
  })
  return changedCount
}

export async function startSingleDocumentProcessing(
  documentId: string,
  opts: { userId?: string; model?: string; unapprove?: boolean },
): Promise<{
  jobId: string
  done: Promise<{
    extractedData: Record<string, unknown>
    status?: string
    discarded: boolean
  }>
}> {
  // Throws ServiceError('not_found' | 'conflict'); takes the run ticket.
  const claim = await claimForProcessing(documentId, {
    unapprove: opts.unapprove,
  })
  const doc = claim.document
  if (claim.unapproved) {
    triggerWebhookAsync(doc.documentTypeId, doc, 'document.unapproved')
  }
  const { runId } = claim

  let job: Awaited<ReturnType<typeof createJob>>
  try {
    job = await createJob({
      documentId,
      documentTypeId: doc.documentTypeId,
      createdBy: opts.userId,
    })
    await updateJobStatus(job.id, 'processing', {
      startedAt: new Date(),
      runId,
    })
  } catch (error) {
    await releaseRun(documentId, runId)
    throw error
  }
  emitJobStarted(job.id, documentId, doc.documentTypeId)

  const done = (async () => {
    try {
      const { data, document, discarded } = await processAndSaveDocument(
        documentId,
        { overrideModel: opts.model, runId },
      )

      const updated = await updateJobStatus(job.id, 'completed', {
        completedAt: new Date(),
        ...(discarded && { note: DISCARDED_NOTE }),
      })
      if (updated) emitJobCompleted(job.id, documentId, doc.documentTypeId)

      return {
        // When discarded, `data` was never saved: report what is saved.
        extractedData: (discarded
          ? (document?.extractedData ?? {})
          : data) as Record<string, unknown>,
        status: document?.status ?? undefined,
        discarded,
      }
    } catch (error) {
      console.error('Failed to process document:', error)
      const message =
        error instanceof Error ? error.message : 'Processing failed'

      try {
        await releaseRun(documentId, runId)
      } catch (releaseError) {
        console.error('Failed to release processing marker:', releaseError)
      }
      const updated = await updateJobStatus(job.id, 'failed', {
        error: message,
        completedAt: new Date(),
      })
      if (updated)
        emitJobFailed(job.id, documentId, doc.documentTypeId, message)

      throw error instanceof Error ? error : new Error(message)
    }
  })()
  // Avoid unhandled-rejection noise if the caller attaches late.
  done.catch(() => {})

  return { jobId: job.id, done }
}

/**
 * Clear the run marker so the in-flight extraction's save becomes a no-op,
 * and fail the in-memory job that held it.
 */
export async function cancelDocumentProcessing(
  documentId: string,
): Promise<DocumentSelect | null> {
  const { document: doc, previousRunId } = await cancelProcessing(documentId)
  if (!doc || !previousRunId) return doc

  const job = await getActiveJobByRunId(previousRunId)
  if (job) {
    const error = 'Cancelled by user'
    const updated = await updateJobStatus(job.id, 'failed', {
      error,
      completedAt: new Date(),
    })
    if (updated) {
      emitJobFailed(job.id, documentId, doc.documentTypeId, error, job.batchId)
      if (job.batchId) {
        // Keep persisted batch progress in step with the failed job.
        const batchJobs = await getJobsByBatchId(job.batchId)
        await updateBatchProgress(
          job.batchId,
          batchJobs.filter((j) => j.status === 'completed').length,
          batchJobs.filter((j) => j.status === 'failed').length,
        )
      }
    }
  }
  return doc
}
