import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@openrouter/ai-sdk-provider', () => ({
  createOpenRouter: vi.fn(() => ({})),
}))
vi.mock('ai', () => ({ streamText: vi.fn() }))
vi.mock('../lib/processing', () => ({
  prepareDocumentForStreaming: vi.fn(),
  safeParseJson: vi.fn(),
}))
vi.mock('../services/batch', () => ({ processBatchInBackground: vi.fn() }))
vi.mock('../services/documents', () => ({
  startSingleDocumentProcessing: vi.fn(),
}))
vi.mock('../lib/db/document-operations', () => ({ getDocument: vi.fn() }))
vi.mock('../lib/db/document-status', () => ({
  claimForProcessing: vi.fn(),
  releaseRun: vi.fn(),
  PROCESSING_STALE_MS: 600_000,
}))
vi.mock('../lib/webhooks', () => ({ triggerWebhookAsync: vi.fn() }))
vi.mock('../lib/db/job-operations', () => ({
  cancelBatch: vi.fn(),
  cancelJob: vi.fn(),
  createBatch: vi.fn(),
  createJob: vi.fn(),
  getActiveJobsForDocumentType: vi.fn(),
  getBatch: vi.fn(),
  getBatchWithJobs: vi.fn(),
  getJob: vi.fn(),
  updateJobStatus: vi.fn(),
}))
vi.mock('../lib/websocket', () => ({
  emitJobCompleted: vi.fn(),
  emitJobFailed: vi.fn(),
  emitJobProgress: vi.fn(),
  emitJobStarted: vi.fn(),
}))
vi.mock('../middleware/auth', () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next()
  return {
    requireAuth: pass,
    requireApiKeyOrAuth: pass,
    requirePermission: () => pass,
  }
})

import { releaseRun } from '../lib/db/document-status'
import {
  cancelBatch,
  cancelJob,
  getBatch,
  getJob,
} from '../lib/db/job-operations'
import { processingRoutes } from './processing'

// biome-ignore lint/suspicious/noExplicitAny: test fixtures
const asAny = (v: unknown) => v as any

beforeEach(() => {
  vi.clearAllMocks()
})

describe('POST /jobs/{id}/cancel', () => {
  it('releases the run marker of the cancelled job', async () => {
    const job = {
      id: 'j1',
      documentId: 'd1',
      runId: 'run-1',
      status: 'failed',
    }
    vi.mocked(getJob).mockResolvedValue(asAny(job))
    vi.mocked(cancelJob).mockResolvedValue(asAny(job))

    const res = await processingRoutes.request('/jobs/j1/cancel', {
      method: 'POST',
    })

    expect(res.status).toBe(200)
    expect(releaseRun).toHaveBeenCalledWith('d1', 'run-1')
  })

  it('does not release when the job has no runId', async () => {
    const job = { id: 'j1', documentId: 'd1', status: 'failed' }
    vi.mocked(getJob).mockResolvedValue(asAny(job))
    vi.mocked(cancelJob).mockResolvedValue(asAny(job))

    await processingRoutes.request('/jobs/j1/cancel', { method: 'POST' })
    expect(releaseRun).not.toHaveBeenCalled()
  })
})

describe('POST /batches/{id}/cancel', () => {
  it("releases each in-flight job's marker", async () => {
    vi.mocked(getBatch).mockResolvedValue(asAny({ status: 'processing' }))
    vi.mocked(cancelBatch).mockResolvedValue(
      asAny({
        batch: { documentTypeId: 't1' },
        cancelledJobs: [
          { id: 'j1', documentId: 'd1', runId: 'r1', batchId: 'b1' },
          { id: 'j2', documentId: 'd2', runId: 'r2', batchId: 'b1' },
          { id: 'j3', documentId: 'd3', batchId: 'b1' },
        ],
      }),
    )
    vi.mocked(releaseRun).mockRejectedValueOnce(new Error('db down'))

    const res = await processingRoutes.request('/batches/b1/cancel', {
      method: 'POST',
    })

    expect(res.status).toBe(200)
    expect(releaseRun).toHaveBeenCalledTimes(2)
    expect(releaseRun).toHaveBeenCalledWith('d1', 'r1')
    expect(releaseRun).toHaveBeenCalledWith('d2', 'r2')
  })
})
