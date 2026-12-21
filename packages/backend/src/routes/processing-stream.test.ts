import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@openrouter/ai-sdk-provider', () => ({
  createOpenRouter: vi.fn(() => () => ({})),
}))
vi.mock('ai', () => ({ streamText: vi.fn() }))
vi.mock('../lib/processing', () => ({
  prepareDocumentForStreaming: vi.fn(),
  safeParseJson: vi.fn((t: string) => {
    try {
      return JSON.parse(t)
    } catch {
      return null
    }
  }),
}))
vi.mock('../services/batch', () => ({ processBatchInBackground: vi.fn() }))
vi.mock('../services/documents', () => ({
  startSingleDocumentProcessing: vi.fn(),
}))
vi.mock('../lib/webhooks', () => ({ triggerWebhookAsync: vi.fn() }))
vi.mock('../lib/db/document-operations', () => ({ getDocument: vi.fn() }))
vi.mock('../lib/db/document-status', () => ({
  claimForProcessing: vi.fn(),
  releaseRun: vi.fn(),
  PROCESSING_STALE_MS: 600_000,
}))
vi.mock('../lib/db/job-operations', () => ({
  DISCARDED_NOTE: 'discarded-note',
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

import { streamText } from 'ai'
import { claimForProcessing, releaseRun } from '../lib/db/document-status'
import { createJob, updateJobStatus } from '../lib/db/job-operations'
import { prepareDocumentForStreaming } from '../lib/processing'
import { triggerWebhookAsync } from '../lib/webhooks'
import { ServiceError } from '../services/errors'
import { processingRoutes } from './processing'

// biome-ignore lint/suspicious/noExplicitAny: test fixtures
const asAny = (v: unknown) => v as any

const DOC_ID = '11111111-1111-4111-8111-111111111111'
const doc = { id: DOC_ID, documentTypeId: 'type-1' }

const post = (body: object = {}, init: RequestInit = {}) =>
  processingRoutes.request('/process/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentId: DOC_ID, ...body }),
    ...init,
  })

function textStreamOf(...chunks: string[]) {
  return {
    textStream: (async function* () {
      yield* chunks
    })(),
  }
}

function context(updateResult: object = { discarded: false, document: null }) {
  return {
    schema: {},
    modelName: 'm',
    systemPrompt: 's',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 't' },
          { type: 'image', image: 'data:x' },
        ],
      },
    ],
    documentId: DOC_ID,
    updateDocumentOnComplete: vi.fn().mockResolvedValue(updateResult),
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(claimForProcessing).mockResolvedValue(
    asAny({ runId: 'run-1', unapproved: false, document: doc }),
  )
  vi.mocked(createJob).mockResolvedValue(asAny({ id: 'job-1' }))
  vi.mocked(updateJobStatus).mockResolvedValue(asAny({ id: 'job-1' }))
  vi.mocked(releaseRun).mockResolvedValue(undefined)
})

describe('POST /process/stream marker lifetime', () => {
  it('claim conflict → 409 JSON, createJob not called', async () => {
    vi.mocked(claimForProcessing).mockRejectedValue(
      new ServiceError('conflict', 'An extraction is already running'),
    )
    const res = await post()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'An extraction is already running',
    })
    expect(createJob).not.toHaveBeenCalled()
    expect(prepareDocumentForStreaming).not.toHaveBeenCalled()
  })

  it('claim not_found → 404', async () => {
    vi.mocked(claimForProcessing).mockRejectedValue(
      new ServiceError('not_found', 'Document not found'),
    )
    expect((await post()).status).toBe(404)
    expect(createJob).not.toHaveBeenCalled()
  })

  it('passes unapprove to the claim and fires document.unapproved once', async () => {
    vi.mocked(claimForProcessing).mockResolvedValue(
      asAny({ runId: 'run-1', unapproved: true, document: doc }),
    )
    vi.mocked(prepareDocumentForStreaming).mockResolvedValue(asAny(context()))
    vi.mocked(streamText).mockReturnValue(asAny(textStreamOf('{"a":1}')))
    await (await post({ unapprove: true })).text()
    expect(claimForProcessing).toHaveBeenCalledWith(DOC_ID, { unapprove: true })
    expect(triggerWebhookAsync).toHaveBeenCalledTimes(1)
    expect(triggerWebhookAsync).toHaveBeenCalledWith(
      'type-1',
      doc,
      'document.unapproved',
    )
  })

  it('prepareDocumentForStreaming receives the runId and a signal', async () => {
    vi.mocked(prepareDocumentForStreaming).mockResolvedValue(asAny(context()))
    vi.mocked(streamText).mockReturnValue(asAny(textStreamOf('{"a":1}')))
    await (await post({ model: 'x' })).text()
    const [id, opts] = vi.mocked(prepareDocumentForStreaming).mock.calls[0]
    expect(id).toBe(DOC_ID)
    expect(opts).toMatchObject({ runId: 'run-1', overrideModel: 'x' })
    expect((opts as { signal?: AbortSignal }).signal).toBeInstanceOf(
      AbortSignal,
    )
    expect(createJob).toHaveBeenCalled()
    expect(updateJobStatus).toHaveBeenCalledWith(
      'job-1',
      'processing',
      expect.objectContaining({ runId: 'run-1' }),
    )
  })

  it('successful stream → complete event and marker released in finally', async () => {
    vi.mocked(prepareDocumentForStreaming).mockResolvedValue(asAny(context()))
    vi.mocked(streamText).mockReturnValue(asAny(textStreamOf('{"a":1}')))
    const text = await (await post()).text()
    expect(text).toContain('event: complete')
    expect(releaseRun).toHaveBeenCalledWith(DOC_ID, 'run-1')
  })

  it('unparseable output → SSE error event and releaseRun called', async () => {
    vi.mocked(prepareDocumentForStreaming).mockResolvedValue(asAny(context()))
    vi.mocked(streamText).mockReturnValue(asAny(textStreamOf('not json')))
    const text = await (await post()).text()
    expect(text).toContain('event: error')
    expect(text).not.toContain('event: complete')
    expect(releaseRun).toHaveBeenCalledWith(DOC_ID, 'run-1')
  })

  it('discarded save → SSE "discarded" event, job completed with note, no complete', async () => {
    const saved = { extractedData: { kept: true }, status: 'approved' }
    vi.mocked(prepareDocumentForStreaming).mockResolvedValue(
      asAny(context({ discarded: true, document: saved })),
    )
    vi.mocked(streamText).mockReturnValue(asAny(textStreamOf('{"a":1}')))
    const text = await (await post()).text()
    expect(text).toContain('event: discarded')
    expect(text).toContain('"kept":true')
    expect(text).not.toContain('event: complete')
    expect(updateJobStatus).toHaveBeenCalledWith(
      'job-1',
      'completed',
      expect.objectContaining({ note: 'discarded-note' }),
    )
    expect(releaseRun).toHaveBeenCalledWith(DOC_ID, 'run-1')
  })

  it('discarded validation rejection → discarded event, streamText never called', async () => {
    vi.mocked(prepareDocumentForStreaming).mockResolvedValue(
      asAny({
        ...context(),
        discardedRejection: { extractedData: {}, status: 'approved' },
      }),
    )
    const text = await (await post()).text()
    expect(text).toContain('event: discarded')
    expect(streamText).not.toHaveBeenCalled()
    expect(releaseRun).toHaveBeenCalledWith(DOC_ID, 'run-1')
  })

  it('prepare throws → 500 and releaseRun called, job failed', async () => {
    vi.mocked(prepareDocumentForStreaming).mockRejectedValue(new Error('boom'))
    const res = await post()
    expect(res.status).toBe(500)
    expect(releaseRun).toHaveBeenCalledWith(DOC_ID, 'run-1')
    expect(updateJobStatus).toHaveBeenCalledWith(
      'job-1',
      'failed',
      expect.objectContaining({ error: 'boom' }),
    )
  })

  it('releaseRun failure is caught and does not break the stream', async () => {
    vi.mocked(prepareDocumentForStreaming).mockResolvedValue(asAny(context()))
    vi.mocked(streamText).mockReturnValue(asAny(textStreamOf('{"a":1}')))
    vi.mocked(releaseRun).mockRejectedValue(new Error('db down'))
    const text = await (await post()).text()
    expect(text).toContain('event: complete')
  })

  it('client abort → abortSignal aborts, releaseRun called, no complete event', async () => {
    vi.mocked(prepareDocumentForStreaming).mockResolvedValue(asAny(context()))
    let received: AbortSignal | undefined
    vi.mocked(streamText).mockImplementation(((opts: {
      abortSignal?: AbortSignal
    }) => {
      received = opts.abortSignal
      return {
        textStream: (async function* () {
          yield '{"a":'
          await new Promise<void>((resolve) =>
            received?.addEventListener('abort', () => resolve()),
          )
          throw new DOMException('aborted', 'AbortError')
        })(),
      }
    }) as never)

    const ac = new AbortController()
    const res = await post({}, { signal: ac.signal })
    const body = res.text().catch(() => '')
    await vi.waitFor(() => expect(streamText).toHaveBeenCalled())
    expect(received?.aborted).toBe(false)
    ac.abort()
    expect(received?.aborted).toBe(true)

    const text = await body
    await vi.waitFor(() =>
      expect(releaseRun).toHaveBeenCalledWith(DOC_ID, 'run-1'),
    )
    expect(text).not.toContain('event: complete')
  })
})
