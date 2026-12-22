import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as string[])

vi.mock('../lib/db/job-operations', () => ({
  DISCARDED_NOTE:
    'discarded: document approved, cancelled or superseded during extraction',
  getBatchWithJobs: vi.fn(),
  getJob: vi.fn(),
  getJobsByBatchId: vi.fn(),
  updateBatchProgress: vi.fn(),
  updateBatchStatus: vi.fn(),
  updateJobStatus: vi.fn(),
}))
vi.mock('../lib/db/document-status', () => ({
  claimForProcessing: vi.fn(),
  releaseRun: vi.fn(),
}))
vi.mock('../lib/processing/processor', () => ({
  processAndSaveDocument: vi.fn(),
}))
vi.mock('../lib/webhooks', () => ({ triggerWebhookAsync: vi.fn() }))
vi.mock('../lib/db/document-type-operations', () => ({
  getDocumentType: vi.fn(),
}))
vi.mock('../lib/websocket', () => ({
  emitBatchCompleted: vi.fn(),
  emitBatchFailed: vi.fn(),
  emitBatchProgress: vi.fn(),
  emitBatchStarted: vi.fn(),
  emitJobCompleted: vi.fn(),
  emitJobFailed: vi.fn(),
  emitJobStarted: vi.fn(),
}))

import { claimForProcessing, releaseRun } from '../lib/db/document-status'
import {
  getJob,
  getJobsByBatchId,
  updateBatchProgress,
  updateJobStatus,
} from '../lib/db/job-operations'
import { processAndSaveDocument } from '../lib/processing/processor'
import { triggerWebhookAsync } from '../lib/webhooks'
import {
  emitBatchCompleted,
  emitBatchFailed,
  emitJobCompleted,
  emitJobFailed,
  emitJobStarted,
} from '../lib/websocket'
import { processBatchInBackground } from './batch'
import { ServiceError } from './errors'

// biome-ignore lint/suspicious/noExplicitAny: test fixtures
const asAny = (v: unknown) => v as any

beforeEach(() => {
  vi.clearAllMocks()
  calls.length = 0
  vi.mocked(getJobsByBatchId).mockResolvedValue(
    asAny([
      { id: 'j1', documentId: 'd1' },
      { id: 'j2', documentId: 'd2' },
    ]),
  )
  vi.mocked(getJob).mockImplementation(async (id) => {
    calls.push(`getJob:${id}`)
    return asAny({ id, status: 'pending' })
  })
  vi.mocked(updateJobStatus).mockImplementation(async (id, status) => {
    calls.push(`status:${id}:${status}`)
    return asAny({ id })
  })
  vi.mocked(emitJobStarted).mockImplementation((id) => {
    calls.push(`started:${id}`)
  })
  vi.mocked(processAndSaveDocument).mockResolvedValue(
    asAny({ data: {}, document: {}, discarded: false }),
  )
})

describe('processBatchInBackground', () => {
  it('orders cancelled check → claim → processing → job:started, and passes runId', async () => {
    vi.mocked(claimForProcessing).mockImplementation(async (id) => {
      calls.push(`claim:${id}`)
      return asAny({ runId: `run-${id}`, unapproved: false, document: {} })
    })
    await processBatchInBackground('b1', 't1', ['d1'], undefined, 1)
    expect(calls.slice(0, 4)).toEqual([
      'getJob:j1',
      'claim:d1',
      'status:j1:processing',
      'started:j1',
    ])
    expect(processAndSaveDocument).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ runId: 'run-d1' }),
    )
  })

  it('claim conflict → job failed, no job:started, batch continues', async () => {
    vi.mocked(claimForProcessing).mockImplementation(async (id) => {
      if (id === 'd1')
        throw new ServiceError('conflict', 'Document is approved')
      return asAny({ runId: 'run-d2', unapproved: false, document: {} })
    })
    await processBatchInBackground('b1', 't1', ['d1', 'd2'], undefined, 1)
    expect(updateJobStatus).toHaveBeenCalledWith(
      'j1',
      'failed',
      expect.objectContaining({ error: 'Document is approved' }),
    )
    expect(emitJobFailed).toHaveBeenCalledWith(
      'j1',
      'd1',
      't1',
      'Document is approved',
      'b1',
    )
    expect(emitJobStarted).not.toHaveBeenCalledWith('j1', 'd1', 't1', 'b1')
    expect(emitJobStarted).toHaveBeenCalledWith('j2', 'd2', 't1', 'b1')
    expect(processAndSaveDocument).toHaveBeenCalledTimes(1)
  })

  it('cancelled batch job finishing discarded emits no job:completed', async () => {
    vi.mocked(claimForProcessing).mockResolvedValue(
      asAny({ runId: 'r', unapproved: false, document: {} }),
    )
    vi.mocked(updateJobStatus).mockImplementation(async (id, status) =>
      status === 'processing' ? asAny({ id }) : undefined,
    )
    vi.mocked(processAndSaveDocument).mockResolvedValue(
      asAny({ data: {}, document: {}, discarded: true }),
    )
    // The job was failed by a single-document cancel in the meantime.
    vi.mocked(getJob).mockResolvedValue(asAny({ id: 'j1', status: 'pending' }))
    vi.mocked(getJob).mockResolvedValueOnce(
      asAny({ id: 'j1', status: 'pending' }),
    )
    vi.mocked(processAndSaveDocument).mockImplementation(async () => {
      vi.mocked(getJob).mockResolvedValue(
        asAny({ id: 'j1', status: 'failed', error: 'Cancelled by user' }),
      )
      return asAny({ data: {}, document: {}, discarded: true })
    })
    await processBatchInBackground('b1', 't1', ['d1'], undefined, 1)
    expect(processAndSaveDocument).toHaveBeenCalled()
    expect(updateJobStatus).toHaveBeenCalledWith(
      'j1',
      'completed',
      expect.objectContaining({ note: expect.any(String) }),
    )
    expect(emitJobCompleted).not.toHaveBeenCalled()
    expect(updateBatchProgress).toHaveBeenLastCalledWith('b1', 0, 1)
    expect(emitBatchCompleted).toHaveBeenCalledWith('b1', 't1', 0, 1, 1)
  })

  it('passes unapprove to the claim and fires document.unapproved once', async () => {
    vi.mocked(claimForProcessing).mockResolvedValue(
      asAny({ runId: 'r', unapproved: true, document: { id: 'd1' } }),
    )
    await processBatchInBackground(
      'b1',
      't1',
      ['d1'],
      undefined,
      1,
      undefined,
      true,
    )
    expect(claimForProcessing).toHaveBeenCalledWith('d1', { unapprove: true })
    expect(triggerWebhookAsync).toHaveBeenCalledTimes(1)
    expect(triggerWebhookAsync).toHaveBeenCalledWith(
      't1',
      { id: 'd1' },
      'document.unapproved',
    )
  })

  it('job cancelled between getJob and processing → run released, document not extracted', async () => {
    vi.mocked(claimForProcessing).mockResolvedValue(
      asAny({ runId: 'r5', unapproved: false, document: {} }),
    )
    // cancelJob landed after getJob: the job is terminal, so the update is refused.
    vi.mocked(updateJobStatus).mockResolvedValue(undefined)
    await processBatchInBackground('b1', 't1', ['d1'], undefined, 1)
    expect(processAndSaveDocument).not.toHaveBeenCalled()
    expect(releaseRun).toHaveBeenCalledWith('d1', 'r5')
    expect(emitJobStarted).not.toHaveBeenCalled()
    expect(updateBatchProgress).toHaveBeenLastCalledWith('b1', 0, 1)
    expect(emitBatchCompleted).toHaveBeenCalledWith('b1', 't1', 0, 1, 1)
  })

  it('a failing release after a late cancel is logged, and the batch still completes', async () => {
    vi.mocked(claimForProcessing).mockResolvedValue(
      asAny({ runId: 'r6', unapproved: false, document: {} }),
    )
    vi.mocked(updateJobStatus).mockResolvedValue(undefined)
    vi.mocked(releaseRun).mockRejectedValueOnce(new Error('db down'))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await processBatchInBackground('b1', 't1', ['d1'], undefined, 1)
    expect(processAndSaveDocument).not.toHaveBeenCalled()
    expect(emitBatchCompleted).toHaveBeenCalled()
    expect(emitBatchFailed).not.toHaveBeenCalled()
    err.mockRestore()
  })

  it('releases the run when processing throws', async () => {
    vi.mocked(claimForProcessing).mockResolvedValue(
      asAny({ runId: 'r9', unapproved: false, document: {} }),
    )
    vi.mocked(processAndSaveDocument).mockRejectedValue(new Error('boom'))
    await processBatchInBackground('b1', 't1', ['d1'], undefined, 1)
    expect(releaseRun).toHaveBeenCalledWith('d1', 'r9')
  })

  it('discarded result → job completed with the discard note', async () => {
    vi.mocked(claimForProcessing).mockResolvedValue(
      asAny({ runId: 'r1', unapproved: false, document: {} }),
    )
    vi.mocked(processAndSaveDocument).mockResolvedValue(
      asAny({ data: {}, document: {}, discarded: true }),
    )
    await processBatchInBackground('b1', 't1', ['d1'], undefined, 1)
    expect(updateJobStatus).toHaveBeenCalledWith(
      'j1',
      'completed',
      expect.objectContaining({
        note: 'discarded: document approved, cancelled or superseded during extraction',
      }),
    )
  })

  it('last document failing is counted and job:failed precedes batch:completed', async () => {
    vi.mocked(claimForProcessing).mockResolvedValue(
      asAny({ runId: 'r1', unapproved: false, document: {} }),
    )
    vi.mocked(processAndSaveDocument).mockRejectedValue(new Error('boom'))
    // slow release proves completion waits for it
    vi.mocked(releaseRun).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    vi.mocked(emitJobFailed).mockImplementation((id) => {
      calls.push(`failed:${id}`)
    })
    vi.mocked(emitBatchCompleted).mockImplementation(
      (_b, _t, completed, failed) => {
        calls.push(`batchCompleted:${completed}/${failed}`)
      },
    )
    await processBatchInBackground('b1', 't1', ['d1'], undefined, 1)
    expect(calls.slice(-2)).toEqual(['failed:j1', 'batchCompleted:0/1'])
  })

  it('non-ServiceError claim failure fails that job and the batch continues', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(claimForProcessing).mockImplementation(async (id) => {
      if (id === 'd1') throw new Error('db down')
      return asAny({ runId: 'r2', unapproved: false, document: {} })
    })
    await processBatchInBackground('b1', 't1', ['d1', 'd2'], undefined, 1)
    expect(updateJobStatus).toHaveBeenCalledWith(
      'j1',
      'failed',
      expect.objectContaining({ error: 'Failed to start processing' }),
    )
    expect(processAndSaveDocument).toHaveBeenCalledTimes(1)
    expect(emitBatchFailed).not.toHaveBeenCalled()
    errSpy.mockRestore()
  })
})
