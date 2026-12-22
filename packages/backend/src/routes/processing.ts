import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import { streamText } from 'ai'
import { streamSSE } from 'hono/streaming'
import { type DocumentSelect, getDocument } from '../lib/db/document-operations'
import { prepareDocumentForStreaming, safeParseJson } from '../lib/processing'
import { triggerWebhookAsync } from '../lib/webhooks'
import { createBatchRequest, processDocumentRequest } from '../schemas'
import { processBatchInBackground } from '../services/batch'
import { startSingleDocumentProcessing } from '../services/documents'
import { ServiceError } from '../services/errors'

// Initialize AI SDK OpenRouter provider for streaming
const openrouterProvider = createOpenRouter({
  apiKey: process.env.OPENROUTER_API_KEY,
})

import {
  claimForProcessing,
  PROCESSING_STALE_MS,
  releaseRun,
} from '../lib/db/document-status'
import {
  cancelBatch,
  cancelJob,
  createBatch,
  createJob,
  DISCARDED_NOTE,
  getActiveJobsForDocumentType,
  getBatch,
  getBatchWithJobs,
  getJob,
  updateJobStatus,
} from '../lib/db/job-operations'
import {
  emitJobCompleted,
  emitJobFailed,
  emitJobProgress,
  emitJobStarted,
} from '../lib/websocket'
import {
  requireApiKeyOrAuth,
  requireAuth,
  requirePermission,
} from '../middleware/auth'

/** Drop the document's run marker if this job still owns it. */
async function releaseJobMarker(job: {
  id: string
  documentId?: string
  runId?: string
}): Promise<void> {
  if (!job.runId || !job.documentId) return
  try {
    await releaseRun(job.documentId, job.runId)
  } catch (error) {
    console.error(`Failed to release run marker for job ${job.id}:`, error)
  }
}

// Shared schemas
const errorResponse = z.object({ error: z.string() })
const successResponse = z.object({ success: z.boolean() })

// Route definitions
const streamProcessRoute = createRoute({
  method: 'post',
  path: '/process/stream',
  tags: ['Processing'],
  summary: 'Process document with SSE streaming',
  middleware: [
    requireApiKeyOrAuth,
    requirePermission('document', 'update'),
  ] as const,
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            documentId: z.string().uuid(),
            model: z.string().optional(),
            skipValidation: z.boolean().optional(),
            unapprove: z.boolean().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: 'SSE stream of processing events' },
    409: {
      description: 'Document is approved or already being extracted',
      content: { 'application/json': { schema: errorResponse } },
    },
    404: {
      description: 'Not found',
      content: { 'application/json': { schema: errorResponse } },
    },
    500: {
      description: 'Server error',
      content: { 'application/json': { schema: errorResponse } },
    },
  },
})

const processDocumentRoute = createRoute({
  method: 'post',
  path: '/process/{documentId}',
  tags: ['Processing'],
  summary: 'Process a single document (non-streaming)',
  middleware: [
    requireApiKeyOrAuth,
    requirePermission('document', 'update'),
  ] as const,
  request: {
    params: z.object({ documentId: z.string().uuid() }),
    body: {
      content: {
        'application/json': { schema: processDocumentRequest.optional() },
      },
    },
  },
  responses: {
    200: {
      description: 'Processing result',
      content: {
        'application/json': {
          schema: z.object({
            success: z.boolean(),
            jobId: z.string().openapi({ description: 'Job ID for tracking' }),
            documentId: z.string(),
            extractedData: z.any(),
            status: z.string().optional(),
            discarded: z.boolean().openapi({
              description:
                'True when the result was not saved (document approved, cancelled or superseded during extraction); extractedData is then the saved data',
            }),
          }),
        },
      },
    },
    400: {
      description: 'Bad request',
      content: { 'application/json': { schema: errorResponse } },
    },
    404: {
      description: 'Not found',
      content: { 'application/json': { schema: errorResponse } },
    },
    409: {
      description:
        'Conflict: document is approved (pass unapprove) or already being processed',
      content: { 'application/json': { schema: errorResponse } },
    },
    500: {
      description: 'Server error',
      content: { 'application/json': { schema: errorResponse } },
    },
  },
})

const createBatchRoute = createRoute({
  method: 'post',
  path: '/batches',
  tags: ['Batches'],
  summary: 'Create and start batch processing',
  middleware: [requireAuth, requirePermission('document', 'update')] as const,
  request: {
    body: { content: { 'application/json': { schema: createBatchRequest } } },
  },
  responses: {
    201: {
      description: 'Batch created',
      content: {
        'application/json': {
          schema: z.object({
            success: z.boolean(),
            batchId: z.string(),
            total: z.number(),
            jobs: z.array(
              z.object({ id: z.string(), documentId: z.string().nullable() }),
            ),
          }),
        },
      },
    },
    400: {
      description: 'Bad request',
      content: { 'application/json': { schema: errorResponse } },
    },
    500: {
      description: 'Server error',
      content: { 'application/json': { schema: errorResponse } },
    },
  },
})

const getBatchRoute = createRoute({
  method: 'get',
  path: '/batches/{id}',
  tags: ['Batches'],
  summary: 'Get batch status',
  middleware: [requireApiKeyOrAuth] as const,
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: 'Batch details',
      content: { 'application/json': { schema: z.any() } },
    },
    404: {
      description: 'Not found',
      content: { 'application/json': { schema: errorResponse } },
    },
    500: {
      description: 'Server error',
      content: { 'application/json': { schema: errorResponse } },
    },
  },
})

const cancelBatchRoute = createRoute({
  method: 'post',
  path: '/batches/{id}/cancel',
  tags: ['Batches'],
  summary: 'Cancel a batch',
  middleware: [requireAuth, requirePermission('document', 'update')] as const,
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: 'Batch cancelled',
      content: { 'application/json': { schema: successResponse } },
    },
    400: {
      description: 'Bad request',
      content: { 'application/json': { schema: errorResponse } },
    },
    404: {
      description: 'Not found',
      content: { 'application/json': { schema: errorResponse } },
    },
    500: {
      description: 'Server error',
      content: { 'application/json': { schema: errorResponse } },
    },
  },
})

const getActiveJobsRoute = createRoute({
  method: 'get',
  path: '/jobs/active',
  tags: ['Jobs'],
  summary: 'Get active jobs for a document type',
  middleware: [requireApiKeyOrAuth] as const,
  request: {
    query: z.object({ documentTypeId: z.string().uuid() }),
  },
  responses: {
    200: {
      description: 'Active jobs',
      content: {
        'application/json': {
          schema: z.object({
            jobs: z.array(
              z.object({
                id: z.string(),
                documentId: z.string().nullable(),
                batchId: z.string().nullable(),
                status: z.string(),
              }),
            ),
          }),
        },
      },
    },
    500: {
      description: 'Server error',
      content: { 'application/json': { schema: errorResponse } },
    },
  },
})

const cancelJobRoute = createRoute({
  method: 'post',
  path: '/jobs/{id}/cancel',
  tags: ['Jobs'],
  summary: 'Cancel a specific job',
  middleware: [requireAuth, requirePermission('document', 'update')] as const,
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: 'Job cancelled',
      content: {
        'application/json': {
          schema: z.object({
            success: z.boolean(),
            job: z.object({
              id: z.string(),
              documentId: z.string().nullable(),
              status: z.string(),
            }),
          }),
        },
      },
    },
    404: {
      description: 'Not found',
      content: { 'application/json': { schema: errorResponse } },
    },
    500: {
      description: 'Server error',
      content: { 'application/json': { schema: errorResponse } },
    },
  },
})

// Create router and register routes
export const processingRoutes = new OpenAPIHono()

  .openapi(streamProcessRoute, async (c) => {
    const { documentId, model, skipValidation, unapprove } = c.req.valid('json')
    const user = c.get('user')

    // Claim first: a refusal is a clean 409/404 with no job and no events.
    let claim: Awaited<ReturnType<typeof claimForProcessing>>
    try {
      claim = await claimForProcessing(documentId, { unapprove })
    } catch (error) {
      if (error instanceof ServiceError) {
        return c.json(
          { error: error.message },
          error.code === 'not_found'
            ? 404
            : error.code === 'conflict'
              ? 409
              : 400,
        )
      }
      throw error
    }
    const { runId } = claim
    const doc = claim.document
    if (claim.unapproved) {
      triggerWebhookAsync(doc.documentTypeId, doc, 'document.unapproved')
    }

    // One deadline per run, ending before its marker would go stale.
    const deadline = AbortSignal.timeout(PROCESSING_STALE_MS - 60_000)

    const release = async () => {
      try {
        await releaseRun(documentId, runId)
      } catch (releaseError) {
        console.error('Failed to release processing marker:', releaseError)
      }
    }

    let job: Awaited<ReturnType<typeof createJob>>
    try {
      job = await createJob({
        documentId,
        documentTypeId: doc.documentTypeId,
        createdBy: user?.id,
      })
      await updateJobStatus(job.id, 'processing', {
        startedAt: new Date(),
        runId,
      })
      emitJobStarted(job.id, documentId, doc.documentTypeId)
    } catch (error) {
      await release()
      throw error
    }

    try {
      const streamingContext = await prepareDocumentForStreaming(documentId, {
        overrideModel: model,
        skipValidation,
        runId,
        signal: deadline,
      })

      const schemaPrompt = `Please analyze the attached document and extract the data according to the provided schema.

Schema to follow:
${JSON.stringify(streamingContext.schema, null, 2)}

Remember: Output ONLY valid JSON that matches this schema. No explanatory text. Start with { and end with }.`

      return streamSSE(c, async (stream) => {
        let fullText = ''

        const finishDiscarded = async (saved: DocumentSelect | null) => {
          const updated = await updateJobStatus(job.id, 'completed', {
            completedAt: new Date(),
            note: DISCARDED_NOTE,
          })
          if (updated) {
            emitJobCompleted(job.id, documentId, doc.documentTypeId)
          }
          await stream.writeSSE({
            event: 'discarded',
            data: JSON.stringify({
              extractedData: saved?.extractedData ?? {},
              status: saved?.status,
            }),
          })
        }

        await stream.writeSSE({
          event: 'started',
          data: JSON.stringify({ jobId: job.id }),
        })

        try {
          if (streamingContext.discardedRejection !== undefined) {
            await finishDiscarded(streamingContext.discardedRejection)
            return
          }

          const imageContent = streamingContext.messages[0].content[1]
          const imageData =
            imageContent.type === 'image' ? imageContent.image : ''

          const runSignal = AbortSignal.any([c.req.raw.signal, deadline])
          const result = streamText({
            model: openrouterProvider(streamingContext.modelName),
            system: streamingContext.systemPrompt,
            abortSignal: runSignal,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: schemaPrompt },
                  { type: 'image', image: imageData },
                ],
              },
            ],
          })

          for await (const chunk of result.textStream) {
            fullText += chunk
            const parsed = safeParseJson(fullText)
            if (parsed) {
              emitJobProgress(
                job.id,
                documentId,
                doc.documentTypeId,
                50,
                parsed,
              )
              await stream.writeSSE({
                event: 'partial',
                data: JSON.stringify(parsed),
              })
            }
          }

          // AI SDK v6 does not throw on abort: the text stream just ends, and
          // the truncated text would still parse. An aborted run never saves.
          if (runSignal.aborted) {
            const reason = deadline.aborted
              ? 'Extraction timed out'
              : 'Client disconnected'
            const updated = await updateJobStatus(job.id, 'failed', {
              error: reason,
              completedAt: new Date(),
            })
            if (updated) {
              emitJobFailed(job.id, documentId, doc.documentTypeId, reason)
            }
            // The client may be gone; a failed write must not escape.
            await stream
              .writeSSE({ event: 'error', data: reason })
              .catch(() => {})
            return
          }

          const finalData = safeParseJson(fullText)
          if (finalData) {
            const saved =
              await streamingContext.updateDocumentOnComplete(finalData)
            if (saved.discarded) {
              await finishDiscarded(saved.document)
            } else {
              const updated = await updateJobStatus(job.id, 'completed', {
                completedAt: new Date(),
              })
              if (updated) {
                emitJobCompleted(job.id, documentId, doc.documentTypeId)
              }
              await stream.writeSSE({
                event: 'complete',
                data: JSON.stringify(finalData),
              })
            }
          } else {
            const updated = await updateJobStatus(job.id, 'failed', {
              error: 'Failed to parse extracted data',
              completedAt: new Date(),
            })
            if (updated) {
              emitJobFailed(
                job.id,
                documentId,
                doc.documentTypeId,
                'Failed to parse extracted data',
              )
            }
            await stream.writeSSE({
              event: 'error',
              data: 'Failed to parse extracted data',
            })
          }

          await stream.writeSSE({
            event: 'done',
            data: 'Processing complete',
          })
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Processing failed'
          const updated = await updateJobStatus(job.id, 'failed', {
            error: message,
            completedAt: new Date(),
          })
          if (updated) {
            emitJobFailed(job.id, documentId, doc.documentTypeId, message)
          }
          await stream.writeSSE({
            event: 'error',
            data: message,
          })
        } finally {
          // Every exit path (complete, parse failure, abort, error) frees the marker.
          await release()
        }
      })
    } catch (error) {
      console.error('Streaming error:', error)
      await release()
      const message =
        error instanceof Error ? error.message : 'Processing failed'
      const updated = await updateJobStatus(job.id, 'failed', {
        error: message,
        completedAt: new Date(),
      })
      if (updated) {
        emitJobFailed(job.id, documentId, doc.documentTypeId, message)
      }
      return c.json({ error: message }, 500)
    }
  })

  .openapi(processDocumentRoute, async (c) => {
    const { documentId } = c.req.valid('param')
    const body = c.req.valid('json')
    const user = c.get('user')

    try {
      const { jobId, done } = await startSingleDocumentProcessing(documentId, {
        userId: user?.id,
        model: body?.model,
        unapprove: body?.unapprove,
      })
      try {
        const { extractedData, status, discarded } = await done
        return c.json(
          {
            success: true,
            jobId,
            documentId,
            extractedData,
            status,
            discarded,
          },
          200,
        )
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Processing failed'
        return c.json({ error: message }, 500)
      }
    } catch (error) {
      if (error instanceof ServiceError) {
        return c.json(
          { error: error.message },
          error.code === 'not_found'
            ? 404
            : error.code === 'conflict'
              ? 409
              : 400,
        )
      }
      throw error
    }
  })

  .openapi(createBatchRoute, async (c) => {
    try {
      const { documentIds, webhookUrl, concurrency, unapprove } =
        c.req.valid('json')
      const user = c.get('user')

      const documents = await Promise.all(
        documentIds.map((id) => getDocument(id)),
      )
      const missingDocs = documentIds.filter((_, i) => !documents[i])

      if (missingDocs.length > 0) {
        return c.json(
          { error: 'Some documents not found', missing: missingDocs },
          400,
        )
      }

      const documentTypeId = documents[0]?.documentTypeId
      if (!documentTypeId) {
        return c.json({ error: 'Could not determine document type' }, 400)
      }
      const differentTypes = documents.filter(
        (d) => d?.documentTypeId !== documentTypeId,
      )
      if (differentTypes.length > 0) {
        return c.json(
          { error: 'All documents must be of the same document type' },
          400,
        )
      }

      const { batch, jobs } = await createBatch({
        documentTypeId,
        documentIds,
        webhookUrl,
        createdBy: user?.id,
      })

      processBatchInBackground(
        batch.id,
        documentTypeId,
        documentIds,
        webhookUrl,
        concurrency,
        undefined,
        unapprove,
      )

      return c.json(
        {
          success: true,
          batchId: batch.id,
          total: documentIds.length,
          jobs: jobs.map((j) => ({ id: j.id, documentId: j.documentId })),
        },
        201,
      )
    } catch (error) {
      console.error('Failed to create batch:', error)
      return c.json({ error: 'Failed to create batch' }, 500)
    }
  })

  .openapi(getBatchRoute, async (c) => {
    try {
      const { id } = c.req.valid('param')
      const result = await getBatchWithJobs(id)
      if (!result) {
        return c.json({ error: 'Batch not found' }, 404)
      }

      return c.json(
        {
          id: result.batch.id,
          status: result.batch.status,
          total: parseInt(result.batch.total, 10),
          completed: parseInt(result.batch.completed || '0', 10),
          failed: parseInt(result.batch.failed || '0', 10),
          webhookUrl: result.batch.webhookUrl,
          createdAt: result.batch.createdAt,
          completedAt: result.batch.completedAt,
          jobs: result.jobs.map((j) => ({
            id: j.id,
            documentId: j.documentId,
            status: j.status,
            error: j.error,
            progress: j.progress,
          })),
        },
        200,
      )
    } catch (error) {
      console.error('Failed to get batch:', error)
      return c.json({ error: 'Failed to get batch' }, 500)
    }
  })

  .openapi(cancelBatchRoute, async (c) => {
    try {
      const { id } = c.req.valid('param')
      const batch = await getBatch(id)
      if (!batch) {
        return c.json({ error: 'Batch not found' }, 404)
      }

      if (batch.status === 'completed' || batch.status === 'cancelled') {
        return c.json({ error: 'Batch already finished' }, 400)
      }

      const result = await cancelBatch(id)
      if (!result) {
        return c.json({ error: 'Failed to cancel batch' }, 500)
      }

      for (const job of result.cancelledJobs) {
        await releaseJobMarker(job)
        if (job.documentId) {
          emitJobFailed(
            job.id,
            job.documentId,
            result.batch.documentTypeId,
            'Batch cancelled',
            job.batchId,
          )
        }
      }

      return c.json({ success: true }, 200)
    } catch (error) {
      console.error('Failed to cancel batch:', error)
      return c.json({ error: 'Failed to cancel batch' }, 500)
    }
  })

  .openapi(getActiveJobsRoute, async (c) => {
    try {
      const { documentTypeId } = c.req.valid('query')
      const jobs = await getActiveJobsForDocumentType(documentTypeId)

      return c.json(
        {
          jobs: jobs.map((j) => ({
            id: j.id,
            documentId: j.documentId ?? null,
            batchId: j.batchId ?? null,
            status: j.status,
          })),
        },
        200,
      )
    } catch (error) {
      console.error('Failed to get active jobs:', error)
      return c.json({ error: 'Failed to get active jobs' }, 500)
    }
  })

  .openapi(cancelJobRoute, async (c) => {
    try {
      const { id } = c.req.valid('param')
      const job = await getJob(id)

      if (!job) {
        return c.json({ error: 'Job not found' }, 404)
      }

      const cancelled = await cancelJob(id)
      if (!cancelled) {
        return c.json({ error: 'Failed to cancel job' }, 500)
      }

      await releaseJobMarker(cancelled)

      let documentTypeId: string | undefined
      if (cancelled.batchId) {
        const batch = await getBatch(cancelled.batchId)
        documentTypeId = batch?.documentTypeId
      }

      if (documentTypeId && cancelled.documentId) {
        emitJobFailed(
          cancelled.id,
          cancelled.documentId,
          documentTypeId,
          'Job cancelled',
          cancelled.batchId,
        )
      }

      return c.json(
        {
          success: true,
          job: {
            id: cancelled.id,
            documentId: cancelled.documentId,
            status: cancelled.status,
          },
        },
        200,
      )
    } catch (error) {
      console.error('Failed to cancel job:', error)
      return c.json({ error: 'Failed to cancel job' }, 500)
    }
  })
