import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/db/document-operations', () => ({
  createDocument: vi.fn(),
  getDocument: vi.fn(),
}))
vi.mock('../lib/db/document-status', () => ({
  transitionDocument: vi.fn(),
  claimForProcessing: vi.fn(),
  releaseRun: vi.fn(),
  cancelProcessing: vi.fn(),
}))
vi.mock('../lib/db/job-operations', () => ({
  DISCARDED_NOTE:
    'discarded: document approved, cancelled or superseded during extraction',
  createBatch: vi.fn(),
  createJob: vi.fn(),
  getActiveJobByRunId: vi.fn(),
  getJobsByBatchId: vi.fn(),
  updateBatchProgress: vi.fn(),
  updateJobStatus: vi.fn(),
}))
vi.mock('../storage', () => ({
  storage: { upload: vi.fn() },
}))
vi.mock('../lib/webhooks', () => ({
  triggerWebhookAsync: vi.fn(),
  triggerWebhook: vi.fn(),
}))
vi.mock('../lib/websocket', () => ({
  emitJobStarted: vi.fn(),
  emitJobCompleted: vi.fn(),
  emitJobFailed: vi.fn(),
}))
vi.mock('../lib/processing', () => ({ processAndSaveDocument: vi.fn() }))
vi.mock('./batch', () => ({ processBatchInBackground: vi.fn() }))

import { createDocument, getDocument } from '../lib/db/document-operations'
import {
  cancelProcessing,
  claimForProcessing,
  releaseRun,
  transitionDocument,
} from '../lib/db/document-status'
import {
  createJob,
  getActiveJobByRunId,
  getJobsByBatchId,
  updateBatchProgress,
  updateJobStatus,
} from '../lib/db/job-operations'
import { processAndSaveDocument } from '../lib/processing'
import { triggerWebhook, triggerWebhookAsync } from '../lib/webhooks'
import { emitJobCompleted, emitJobFailed } from '../lib/websocket'
import { storage } from '../storage'
import {
  bulkUpdateStatusWithWebhooks,
  cancelDocumentProcessing,
  startSingleDocumentProcessing,
  updateDocumentWithWebhooks,
  uploadDocuments,
} from './documents'
import { ServiceError } from './errors'

// biome-ignore lint/suspicious/noExplicitAny: test fixtures
const asAny = (v: unknown) => v as any

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(updateJobStatus).mockResolvedValue(asAny({}))
})

describe('updateDocumentWithWebhooks', () => {
  const base = { id: 'd1', documentTypeId: 't1' }
  const transition = vi.mocked(transitionDocument)

  it('approve when the guard matches fires document.approved once', async () => {
    const doc = asAny({ ...base, status: 'processed' })
    const updated = asAny({ ...base, status: 'approved' })
    transition.mockResolvedValue({ changed: true, document: updated })
    const res = await updateDocumentWithWebhooks(doc, { status: 'approved' })
    expect(res).toEqual({ document: updated, changed: true })
    expect(transition).toHaveBeenCalledWith(
      'd1',
      { statusNot: 'approved' },
      expect.objectContaining({ status: 'approved' }),
    )
    expect(triggerWebhookAsync).toHaveBeenCalledTimes(1)
    expect(triggerWebhookAsync).toHaveBeenCalledWith(
      't1',
      updated,
      'document.approved',
    )
  })

  it('approve with changed: false fires nothing and returns the current document', async () => {
    const doc = asAny({ ...base, status: 'processed' })
    const current = asAny({ ...base, status: 'approved' })
    transition.mockResolvedValue({ changed: false, document: current })
    const res = await updateDocumentWithWebhooks(doc, { status: 'approved' })
    expect(res).toEqual({ document: current, changed: false })
    expect(triggerWebhookAsync).not.toHaveBeenCalled()
  })

  it('approve passes clearMarker: true', async () => {
    transition.mockResolvedValue({ changed: true, document: asAny(base) })
    await updateDocumentWithWebhooks(asAny({ ...base, status: 'processed' }), {
      status: 'approved',
    })
    expect(transition.mock.calls[0][2]).toMatchObject({ clearMarker: true })
  })

  it.each([
    ['rejected', 'processed'],
    ['pending', 'processed'],
    ['processed', 'approved'],
  ] as const)('a human status change to %s (from %s) cancels a running extraction (clearMarker)', async (status, from) => {
    transition.mockResolvedValue({ changed: true, document: asAny(base) })
    await updateDocumentWithWebhooks(asAny({ ...base, status: from }), {
      status,
    })
    expect(transition.mock.calls[0][2]).toMatchObject({ clearMarker: true })
  })

  it('unapprove uses statusIs approved and fires document.unapproved only when changed', async () => {
    const doc = asAny({ ...base, status: 'approved' })
    const updated = asAny({ ...base, status: 'processed' })
    transition.mockResolvedValueOnce({ changed: true, document: updated })
    await updateDocumentWithWebhooks(doc, { status: 'processed' })
    expect(transition).toHaveBeenCalledWith(
      'd1',
      { statusIs: 'approved' },
      expect.objectContaining({ status: 'processed' }),
    )
    expect(triggerWebhookAsync).toHaveBeenCalledTimes(1)
    expect(triggerWebhookAsync).toHaveBeenCalledWith(
      't1',
      updated,
      'document.unapproved',
    )

    vi.clearAllMocks()
    transition.mockResolvedValueOnce({ changed: false, document: updated })
    await updateDocumentWithWebhooks(doc, { status: 'processed' })
    expect(triggerWebhookAsync).not.toHaveBeenCalled()
  })

  it('other → other uses statusNot approved and fires nothing', async () => {
    const updated = asAny({ ...base, status: 'rejected' })
    transition.mockResolvedValue({ changed: true, document: updated })
    await updateDocumentWithWebhooks(asAny({ ...base, status: 'processed' }), {
      status: 'rejected',
      rejectionReason: 'blurry',
    })
    expect(transition).toHaveBeenCalledWith(
      'd1',
      { statusNot: 'approved' },
      expect.objectContaining({
        status: 'rejected',
        rejectionReason: 'blurry',
      }),
    )
    expect(triggerWebhookAsync).not.toHaveBeenCalled()
  })

  it('extractedData without status also clears the marker', async () => {
    transition.mockResolvedValue({ changed: true, document: asAny(base) })
    await updateDocumentWithWebhooks(asAny({ ...base, status: 'processed' }), {
      extractedData: { a: 1 },
    })
    expect(transition).toHaveBeenCalledWith(
      'd1',
      {},
      expect.objectContaining({ extractedData: { a: 1 }, clearMarker: true }),
    )
    expect(triggerWebhookAsync).not.toHaveBeenCalled()
  })

  it('does not clear the marker for edits that are not extractedData', async () => {
    transition.mockResolvedValue({ changed: true, document: asAny(base) })
    await updateDocumentWithWebhooks(asAny({ ...base, status: 'processed' }), {
      rejectionReason: 'x',
    })
    expect(transition.mock.calls[0][2].clearMarker).toBeFalsy()
  })

  it('status + extractedData when the guard fails (status moved elsewhere) → ServiceError conflict', async () => {
    transition.mockResolvedValue({
      changed: false,
      document: asAny({ ...base, status: 'rejected' }),
    })
    await expect(
      updateDocumentWithWebhooks(asAny({ ...base, status: 'approved' }), {
        status: 'processed',
        extractedData: { a: 1 },
      }),
    ).rejects.toMatchObject({ name: 'ServiceError', code: 'conflict' })
    expect(triggerWebhookAsync).not.toHaveBeenCalled()
  })

  it('resending the current status with edits applies the edits, no status webhook', async () => {
    const current = asAny({ ...base, status: 'approved' })
    const edited = asAny({
      ...base,
      status: 'approved',
      extractedData: { a: 1 },
    })
    transition
      .mockResolvedValueOnce({ changed: false, document: current })
      .mockResolvedValueOnce({ changed: true, document: edited })
    const res = await updateDocumentWithWebhooks(
      asAny({ ...base, status: 'approved' }),
      {
        status: 'approved',
        extractedData: { a: 1 },
      },
    )
    expect(res).toEqual({ document: edited, changed: true })
    expect(transition).toHaveBeenNthCalledWith(
      2,
      'd1',
      {},
      expect.objectContaining({ extractedData: { a: 1 }, clearMarker: true }),
    )
    expect(transition.mock.calls[1][2]).not.toHaveProperty('status')
    expect(triggerWebhookAsync).not.toHaveBeenCalled()
  })

  it('returns a null document when the row is gone', async () => {
    transition.mockResolvedValue({ changed: false, document: null })
    const res = await updateDocumentWithWebhooks(
      asAny({ ...base, status: 'pending' }),
      { status: 'approved' },
    )
    expect(res).toEqual({ document: null, changed: false })
    expect(triggerWebhookAsync).not.toHaveBeenCalled()
  })
})

describe('bulkUpdateStatusWithWebhooks', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0))

  it('fires one webhook per changed document and returns the changed count', async () => {
    const a = asAny({ id: 'a', documentTypeId: 't1', status: 'processed' })
    const b = asAny({ id: 'b', documentTypeId: 't1', status: 'approved' })
    vi.mocked(getDocument).mockImplementation(async (id) =>
      id === 'a' ? a : id === 'b' ? b : null,
    )
    vi.mocked(triggerWebhook).mockResolvedValue(undefined as never)
    vi.mocked(transitionDocument).mockImplementation(async (id) =>
      id === 'a'
        ? { changed: true, document: asAny({ ...a, status: 'approved' }) }
        : { changed: false, document: b },
    )
    const count = await bulkUpdateStatusWithWebhooks(
      ['a', 'b', 'c'],
      'approved',
      'u1',
    )
    await flush()
    expect(count).toBe(1)
    expect(triggerWebhook).toHaveBeenCalledTimes(1)
    expect(triggerWebhook).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ id: 'a' }),
      'document.approved',
    )
  })

  it('dedupes ids: [a, a] approve → 1 webhook, returns 1', async () => {
    const a = asAny({ id: 'a', documentTypeId: 't1', status: 'processed' })
    vi.mocked(getDocument).mockResolvedValue(a)
    vi.mocked(triggerWebhook).mockResolvedValue(undefined as never)
    vi.mocked(transitionDocument)
      .mockResolvedValueOnce({ changed: true, document: a })
      .mockResolvedValue({ changed: false, document: a })
    const count = await bulkUpdateStatusWithWebhooks(['a', 'a'], 'approved')
    await flush()
    expect(count).toBe(1)
    expect(transitionDocument).toHaveBeenCalledTimes(1)
    expect(triggerWebhook).toHaveBeenCalledTimes(1)
  })

  it('runs at most 5 webhooks at once, without blocking the result', async () => {
    const ids = Array.from({ length: 8 }, (_, i) => `d${i}`)
    vi.mocked(getDocument).mockImplementation(async (id) =>
      asAny({ id, documentTypeId: 't1', status: 'processed' }),
    )
    vi.mocked(transitionDocument).mockImplementation(async (id) => ({
      changed: true,
      document: asAny({ id, documentTypeId: 't1', status: 'approved' }),
    }))
    let inFlight = 0
    let peak = 0
    const releases: Array<() => void> = []
    vi.mocked(triggerWebhook).mockImplementation(() => {
      inFlight++
      peak = Math.max(peak, inFlight)
      return new Promise<void>((resolve) => {
        releases.push(() => {
          inFlight--
          resolve()
        })
      }) as never
    })
    const count = await bulkUpdateStatusWithWebhooks(ids, 'approved')
    expect(count).toBe(8)
    await flush()
    expect(inFlight).toBe(5)
    while (releases.length > 0) {
      releases.shift()?.()
      await flush()
    }
    expect(triggerWebhook).toHaveBeenCalledTimes(8)
    expect(peak).toBe(5)
  })
})

describe('uploadDocuments', () => {
  const docType = asAny({ id: 't1', slug: 'invoices' })

  it('upload rejects unsupported type', async () => {
    const res = await uploadDocuments(
      docType,
      [{ name: 'a.txt', type: 'text/plain', buffer: Buffer.from('x') }],
      {},
    )
    expect(res.results[0]).toEqual({
      filename: 'a.txt',
      success: false,
      error: 'Unsupported file type: text/plain',
    })
    expect(storage.upload).not.toHaveBeenCalled()
    expect(res.summary).toEqual({ total: 1, uploaded: 0, failed: 1 })
  })

  it('upload fires document.uploaded once per stored file', async () => {
    vi.mocked(storage.upload).mockResolvedValue('key')
    vi.mocked(createDocument).mockImplementation(async () =>
      asAny({ id: 'doc-1', documentTypeId: 't1' }),
    )
    const res = await uploadDocuments(
      docType,
      [
        { name: 'a.png', type: 'image/png', buffer: Buffer.from('x') },
        { name: 'b.pdf', type: '', buffer: Buffer.from('y') },
        { name: 'c.txt', type: 'text/plain', buffer: Buffer.from('z') },
      ],
      { userId: 'u1' },
    )
    expect(triggerWebhookAsync).toHaveBeenCalledTimes(2)
    expect(triggerWebhookAsync).toHaveBeenCalledWith(
      't1',
      expect.anything(),
      'document.uploaded',
    )
    expect(res.summary).toEqual({ total: 3, uploaded: 2, failed: 1 })
    expect(res.jobIds).toBeUndefined()
  })
})

describe('startSingleDocumentProcessing', () => {
  const claim = vi.mocked(claimForProcessing)
  const claimed = (unapproved = false) =>
    asAny({
      runId: 'r1',
      unapproved,
      document: { id: 'd1', documentTypeId: 't1' },
    })

  it('propagates not_found from the claim', async () => {
    claim.mockRejectedValue(new ServiceError('not_found', 'Document not found'))
    await expect(startSingleDocumentProcessing('x', {})).rejects.toMatchObject({
      code: 'not_found',
    })
    expect(createJob).not.toHaveBeenCalled()
  })

  it('on processed → claims (no "already processed" refusal)', async () => {
    claim.mockResolvedValue(claimed())
    vi.mocked(createJob).mockResolvedValue(asAny({ id: 'j1' }))
    vi.mocked(processAndSaveDocument).mockResolvedValue(
      asAny({
        data: { a: 1 },
        document: { status: 'processed' },
        discarded: false,
      }),
    )
    const { done } = await startSingleDocumentProcessing('d1', {})
    await expect(done).resolves.toEqual({
      extractedData: { a: 1 },
      status: 'processed',
      discarded: false,
    })
    expect(claim).toHaveBeenCalledWith('d1', { unapprove: undefined })
    expect(processAndSaveDocument).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ runId: 'r1' }),
    )
  })

  it('approved without unapprove → conflict, no job', async () => {
    claim.mockRejectedValue(
      new ServiceError('conflict', 'Document is approved.'),
    )
    const p = startSingleDocumentProcessing('d1', {})
    await expect(p).rejects.toMatchObject({ code: 'conflict' })
    expect(createJob).not.toHaveBeenCalled()
  })

  it('with unapprove → claim({ unapprove: true }) and document.unapproved fired once', async () => {
    claim.mockResolvedValue(claimed(true))
    vi.mocked(createJob).mockResolvedValue(asAny({ id: 'j1' }))
    vi.mocked(processAndSaveDocument).mockResolvedValue(
      asAny({ data: {}, document: { status: 'processed' }, discarded: false }),
    )
    const { done } = await startSingleDocumentProcessing('d1', {
      unapprove: true,
    })
    await done
    expect(claim).toHaveBeenCalledWith('d1', { unapprove: true })
    expect(triggerWebhookAsync).toHaveBeenCalledTimes(1)
    expect(triggerWebhookAsync).toHaveBeenCalledWith(
      't1',
      { id: 'd1', documentTypeId: 't1' },
      'document.unapproved',
    )
  })

  it('processing failure marks job failed and releases the run', async () => {
    claim.mockResolvedValue(claimed())
    vi.mocked(createJob).mockResolvedValue(asAny({ id: 'j1' }))
    vi.mocked(processAndSaveDocument).mockRejectedValue(new Error('boom'))
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { jobId, done } = await startSingleDocumentProcessing('d1', {})
    expect(jobId).toBe('j1')
    await expect(done).rejects.toThrow('boom')
    expect(updateJobStatus).toHaveBeenCalledWith(
      'j1',
      'failed',
      expect.objectContaining({ error: 'boom' }),
    )
    expect(emitJobFailed).toHaveBeenCalledWith('j1', 'd1', 't1', 'boom')
    expect(releaseRun).toHaveBeenCalledWith('d1', 'r1')
    errSpy.mockRestore()
  })

  it('cancelled run finishing discarded does not overwrite the failure or emit job:completed', async () => {
    claim.mockResolvedValue(claimed())
    vi.mocked(createJob).mockResolvedValue(asAny({ id: 'j1' }))
    // The job was already failed by cancel: the guard reports "not updated".
    vi.mocked(updateJobStatus).mockImplementation(async (_id, status) =>
      status === 'processing' ? asAny({}) : undefined,
    )
    vi.mocked(processAndSaveDocument).mockResolvedValue(
      asAny({ data: {}, document: { status: 'pending' }, discarded: true }),
    )
    const { done } = await startSingleDocumentProcessing('d1', {})
    await done
    expect(emitJobCompleted).not.toHaveBeenCalled()
    expect(emitJobFailed).not.toHaveBeenCalled()
  })

  it('discarded → job completed with a note, extractedData is the saved doc', async () => {
    claim.mockResolvedValue(claimed())
    vi.mocked(createJob).mockResolvedValue(asAny({ id: 'j1' }))
    vi.mocked(processAndSaveDocument).mockResolvedValue(
      asAny({
        data: { fresh: 1 },
        document: { status: 'approved', extractedData: { saved: 1 } },
        discarded: true,
      }),
    )
    const { done } = await startSingleDocumentProcessing('d1', {})
    await expect(done).resolves.toEqual({
      extractedData: { saved: 1 },
      status: 'approved',
      discarded: true,
    })
    expect(updateJobStatus).toHaveBeenCalledWith(
      'j1',
      'completed',
      expect.objectContaining({
        note: 'discarded: document approved, cancelled or superseded during extraction',
      }),
    )
  })
})

describe('cancelDocumentProcessing', () => {
  it('fails the active job and emits job:failed', async () => {
    const doc = { id: 'd1', documentTypeId: 't1' }
    vi.mocked(cancelProcessing).mockResolvedValue(
      asAny({ document: doc, previousRunId: 'run-1' }),
    )
    vi.mocked(getActiveJobByRunId).mockResolvedValue(
      asAny({ id: 'j1', batchId: 'b1' }),
    )
    vi.mocked(getJobsByBatchId).mockResolvedValue([])

    const result = await cancelDocumentProcessing('d1')

    expect(result).toBe(doc)
    expect(getActiveJobByRunId).toHaveBeenCalledWith('run-1')
    expect(updateJobStatus).toHaveBeenCalledWith(
      'j1',
      'failed',
      expect.objectContaining({ error: 'Cancelled by user' }),
    )
    expect(emitJobFailed).toHaveBeenCalledWith(
      'j1',
      'd1',
      't1',
      'Cancelled by user',
      'b1',
    )
  })

  it('refreshes persisted batch progress when the job belongs to a batch', async () => {
    vi.mocked(cancelProcessing).mockResolvedValue(
      asAny({
        document: { id: 'd1', documentTypeId: 't1' },
        previousRunId: 'run-1',
      }),
    )
    vi.mocked(getActiveJobByRunId).mockResolvedValue(
      asAny({ id: 'j1', batchId: 'b1' }),
    )
    vi.mocked(getJobsByBatchId).mockResolvedValue(
      asAny([
        { id: 'j1', status: 'failed' },
        { id: 'j2', status: 'completed' },
        { id: 'j3', status: 'pending' },
      ]),
    )
    await cancelDocumentProcessing('d1')
    expect(updateBatchProgress).toHaveBeenCalledWith('b1', 1, 1)
  })

  it('touches no job when there was no active run', async () => {
    const doc = { id: 'd1', documentTypeId: 't1' }
    vi.mocked(cancelProcessing).mockResolvedValue(
      asAny({ document: doc, previousRunId: null }),
    )

    expect(await cancelDocumentProcessing('d1')).toBe(doc)
    expect(getActiveJobByRunId).not.toHaveBeenCalled()
    expect(updateJobStatus).not.toHaveBeenCalled()
    expect(emitJobFailed).not.toHaveBeenCalled()
  })

  it('returns null for a missing document', async () => {
    vi.mocked(cancelProcessing).mockResolvedValue({
      document: null,
      previousRunId: null,
    })
    expect(await cancelDocumentProcessing('nope')).toBeNull()
  })
})
