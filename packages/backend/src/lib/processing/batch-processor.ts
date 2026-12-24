import pLimit from 'p-limit'
import { releaseRun } from '../db/document-status'
import { processAndSaveDocument } from './processor'
import type { ProcessingOptions } from './shared'

const DEFAULT_CONCURRENCY = 5

export type BatchProgressCallback = (
  completed: number,
  total: number,
  documentId: string,
  error?: Error,
  discarded?: boolean,
) => void | Promise<void>

export interface BatchResult {
  completed: string[]
  failed: Array<{ documentId: string; error: string }>
  skipped: string[]
}

export type ShouldProcessCheck = (
  documentId: string,
) => Promise<{ runId: string } | false>

/**
 * Process multiple documents concurrently with cancellation support
 * @param documentIds - Array of document IDs to process
 * @param options - Processing options
 * @param shouldProcess - Callback that checks cancellation and claims the document; returns the run ticket, or false to skip
 * @param onProgress - Callback for progress updates
 * @param concurrency - Maximum number of concurrent document processing tasks (default: 5)
 */
export async function processDocumentBatch(
  documentIds: string[],
  options: ProcessingOptions,
  shouldProcess: ShouldProcessCheck,
  onProgress?: BatchProgressCallback,
  concurrency: number = DEFAULT_CONCURRENCY,
): Promise<BatchResult> {
  const results: BatchResult = {
    completed: [],
    failed: [],
    skipped: [],
  }

  let completedCount = 0
  const limit = pLimit(concurrency)

  const tasks = documentIds.map((documentId) =>
    limit(async () => {
      // Check if this document should still be processed (job not cancelled)
      const ticket = await shouldProcess(documentId)
      if (!ticket) {
        results.skipped.push(documentId)
        completedCount++
        return
      }
      const { runId } = ticket

      let outcome: { discarded: boolean } | { error: Error }
      try {
        const { discarded } = await processAndSaveDocument(documentId, {
          ...options,
          runId,
        })
        outcome = { discarded }
      } catch (error) {
        // Free the marker before reporting so a retry isn't blocked
        try {
          await releaseRun(documentId, runId)
        } catch (releaseError) {
          console.error(
            `[processing] failed to release run for ${documentId}:`,
            releaseError,
          )
        }
        outcome = {
          error: error instanceof Error ? error : new Error('Unknown error'),
        }
      }

      completedCount++
      if ('error' in outcome) {
        results.failed.push({ documentId, error: outcome.error.message })
        await onProgress?.(
          completedCount,
          documentIds.length,
          documentId,
          outcome.error,
        )
      } else {
        results.completed.push(documentId)
        await onProgress?.(
          completedCount,
          documentIds.length,
          documentId,
          undefined,
          outcome.discarded,
        )
      }
    }),
  )

  await Promise.all(tasks)

  return results
}
