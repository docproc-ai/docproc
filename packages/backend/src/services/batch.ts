import { claimForProcessing, releaseRun } from '../lib/db/document-status'
import {
  DISCARDED_NOTE,
  getBatchWithJobs,
  getJob,
  getJobsByBatchId,
  updateBatchProgress,
  updateBatchStatus,
  updateJobStatus,
} from '../lib/db/job-operations'
import { processDocumentBatch } from '../lib/processing/batch-processor'
import { triggerWebhookAsync } from '../lib/webhooks'
import {
  emitBatchCompleted,
  emitBatchFailed,
  emitBatchProgress,
  emitBatchStarted,
  emitJobCompleted,
  emitJobFailed,
  emitJobStarted,
} from '../lib/websocket'
import { ServiceError } from './errors'

async function finalOutcome(jobId: string): Promise<'completed' | 'failed'> {
  const job = await getJob(jobId)
  return job?.status === 'completed' ? 'completed' : 'failed'
}

/**
 * Process batch in background
 * Updates job and batch status as processing progresses
 * Emits WebSocket events for real-time progress tracking
 * Processes concurrently with configurable limit and checks for cancellation
 */
export async function processBatchInBackground(
  batchId: string,
  documentTypeId: string,
  documentIds: string[],
  webhookUrl?: string,
  concurrency?: number,
  overrideModel?: string,
  unapprove?: boolean,
) {
  try {
    await updateBatchStatus(batchId, 'processing')
    emitBatchStarted(batchId, documentTypeId, documentIds.length)

    const jobs = await getJobsByBatchId(batchId)
    const jobMap = new Map(
      jobs.filter((j) => j.documentId).map((j) => [j.documentId, j.id]),
    )

    let completed = 0
    let failed = 0
    let skipped = 0

    await processDocumentBatch(
      documentIds,
      { overrideModel },
      async (documentId) => {
        const jobId = jobMap.get(documentId)
        if (!jobId) return false

        const job = await getJob(jobId)
        if (!job || job.status === 'failed') {
          skipped++
          await updateBatchProgress(batchId, completed, failed + skipped)
          emitBatchProgress(
            batchId,
            documentTypeId,
            completed,
            failed + skipped,
            documentIds.length,
          )
          return false
        }

        let claim: Awaited<ReturnType<typeof claimForProcessing>>
        try {
          claim = await claimForProcessing(documentId, { unapprove })
        } catch (error) {
          const message =
            error instanceof ServiceError
              ? error.message
              : 'Failed to start processing'
          if (!(error instanceof ServiceError)) {
            console.error(`[batch] claim failed for ${documentId}:`, error)
          }
          failed++
          const updated = await updateJobStatus(jobId, 'failed', {
            error: message,
            completedAt: new Date(),
          })
          if (updated) {
            emitJobFailed(jobId, documentId, documentTypeId, message, batchId)
          }
          await updateBatchProgress(batchId, completed, failed + skipped)
          emitBatchProgress(
            batchId,
            documentTypeId,
            completed,
            failed + skipped,
            documentIds.length,
          )
          return false
        }
        if (claim.unapproved) {
          triggerWebhookAsync(
            documentTypeId,
            claim.document,
            'document.unapproved',
          )
        }

        const started = await updateJobStatus(jobId, 'processing', {
          startedAt: new Date(),
          runId: claim.runId,
        })
        if (!started) {
          // cancelJob landed after getJob: free the claim and skip the document.
          try {
            await releaseRun(documentId, claim.runId)
          } catch (releaseError) {
            console.error(
              `[batch] failed to release run for ${documentId}:`,
              releaseError,
            )
          }
          skipped++
          await updateBatchProgress(batchId, completed, failed + skipped)
          emitBatchProgress(
            batchId,
            documentTypeId,
            completed,
            failed + skipped,
            documentIds.length,
          )
          return false
        }
        emitJobStarted(jobId, documentId, documentTypeId, batchId)
        return { runId: claim.runId }
      },
      async (_completedCount, total, documentId, error, discarded) => {
        const jobId = jobMap.get(documentId)
        if (!jobId) return

        // Count by the job's real final state: a refused update means the
        // job was already finalized (e.g. cancelled) and keeps that bucket.
        let outcome: 'completed' | 'failed'
        if (error) {
          const updated = await updateJobStatus(jobId, 'failed', {
            error: error.message,
            completedAt: new Date(),
          })
          if (updated) {
            outcome = 'failed'
            emitJobFailed(
              jobId,
              documentId,
              documentTypeId,
              error.message,
              batchId,
            )
          } else {
            outcome = await finalOutcome(jobId)
          }
        } else {
          const updated = await updateJobStatus(jobId, 'completed', {
            completedAt: new Date(),
            ...(discarded && { note: DISCARDED_NOTE }),
          })
          if (updated) {
            outcome = 'completed'
            emitJobCompleted(jobId, documentId, documentTypeId, batchId)
          } else {
            outcome = await finalOutcome(jobId)
          }
        }
        if (outcome === 'completed') completed++
        else failed++

        await updateBatchProgress(batchId, completed, failed + skipped)
        emitBatchProgress(
          batchId,
          documentTypeId,
          completed,
          failed + skipped,
          total,
        )
      },
      concurrency,
    )

    await updateBatchStatus(batchId, 'completed')
    emitBatchCompleted(
      batchId,
      documentTypeId,
      completed,
      failed + skipped,
      documentIds.length,
    )

    if (webhookUrl) {
      const batchResult = await getBatchWithJobs(batchId)
      if (batchResult) {
        try {
          await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event: 'batch.completed',
              batchId,
              status: batchResult.batch.status,
              total: parseInt(batchResult.batch.total, 10),
              completed: parseInt(batchResult.batch.completed || '0', 10),
              failed: parseInt(batchResult.batch.failed || '0', 10),
            }),
          })
        } catch (webhookError) {
          console.error('Webhook call failed:', webhookError)
        }
      }
    }
  } catch (error) {
    console.error('Batch processing failed:', error)
    await updateBatchStatus(batchId, 'failed')
    emitBatchFailed(
      batchId,
      documentTypeId,
      error instanceof Error ? error.message : 'Unknown error',
    )
  }
}
