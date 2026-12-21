import { beforeEach, describe, expect, it, vi } from 'vitest'

const send = vi.hoisted(() => vi.fn())
vi.mock('@openrouter/sdk', () => ({
  OpenRouter: class {
    chat = { send }
  },
}))
vi.mock('../db/document-operations', () => ({
  getDocument: vi.fn(),
  updateDocument: vi.fn(),
}))
vi.mock('../db/document-type-operations', () => ({ getDocumentType: vi.fn() }))
vi.mock('../db/document-status', () => ({
  PROCESSING_STALE_MS: 600_000,
  saveRunResult: vi.fn(),
}))
vi.mock('../../storage', () => ({
  storage: { download: vi.fn() },
}))
vi.mock('../webhooks', () => ({ triggerWebhookAsync: vi.fn() }))

import { storage } from '../../storage'
import { getDocument, updateDocument } from '../db/document-operations'
import { saveRunResult } from '../db/document-status'
import { getDocumentType } from '../db/document-type-operations'
import { triggerWebhookAsync } from '../webhooks'
import { processAndSaveDocument } from './processor'

// biome-ignore lint/suspicious/noExplicitAny: test fixtures
const asAny = (v: unknown) => v as any
const save = vi.mocked(saveRunResult)

const reply = (content: string) => ({
  choices: [{ message: { content } }],
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getDocument).mockResolvedValue(
    asAny({
      id: 'd1',
      documentTypeId: 't1',
      filename: 'a.png',
      storagePath: 'p',
    }),
  )
  vi.mocked(getDocumentType).mockResolvedValue(
    asAny({ id: 't1', schema: { type: 'object' }, modelName: 'm' }),
  )
  vi.mocked(storage.download).mockResolvedValue(
    asAny({ buffer: Buffer.from('x') }),
  )
})

describe('processAndSaveDocument', () => {
  it('changed: false → discarded: true, no document.processed webhook', async () => {
    send.mockResolvedValue(reply('{"a":1}'))
    const current = asAny({
      id: 'd1',
      status: 'approved',
      extractedData: { z: 9 },
    })
    save.mockResolvedValue({ changed: false, document: current })

    const res = await processAndSaveDocument('d1', { runId: 'r1' })

    expect(res.discarded).toBe(true)
    expect(res.document).toBe(current)
    expect(save).toHaveBeenCalledWith(
      'd1',
      'r1',
      expect.objectContaining({ status: 'processed', extractedData: { a: 1 } }),
    )
    expect(triggerWebhookAsync).not.toHaveBeenCalled()
    expect(updateDocument).not.toHaveBeenCalled()
  })

  it('changed: true → webhook fired, not discarded', async () => {
    send.mockResolvedValue(reply('{"a":1}'))
    const saved = asAny({ id: 'd1', status: 'processed' })
    save.mockResolvedValue({ changed: true, document: saved })
    const res = await processAndSaveDocument('d1', { runId: 'r1' })
    expect(res.discarded).toBe(false)
    expect(triggerWebhookAsync).toHaveBeenCalledWith(
      't1',
      saved,
      'document.processed',
    )
  })

  it('validation rejection uses saveRunResult (guarded), not updateDocument', async () => {
    vi.mocked(getDocumentType).mockResolvedValue(
      asAny({
        id: 't1',
        schema: {},
        modelName: 'm',
        validationInstructions: 'must be an invoice',
      }),
    )
    send.mockResolvedValue(reply('{"isValid":false,"reason":"nope"}'))
    save.mockResolvedValue({ changed: true, document: asAny({}) })

    await expect(processAndSaveDocument('d1', { runId: 'r1' })).rejects.toThrow(
      'Document validation failed: nope',
    )
    expect(save).toHaveBeenCalledWith('d1', 'r1', {
      status: 'rejected',
      rejectionReason: 'nope',
    })
    expect(updateDocument).not.toHaveBeenCalled()
  })

  it('passes an abort signal to the AI call', async () => {
    send.mockResolvedValue(reply('{"a":1}'))
    save.mockResolvedValue({ changed: true, document: asAny({}) })
    await processAndSaveDocument('d1', { runId: 'r1' })
    expect(send.mock.calls[0][1]).toMatchObject({
      signal: expect.any(AbortSignal),
    })
  })

  it('a discarded validation rejection returns discarded instead of throwing', async () => {
    vi.mocked(getDocumentType).mockResolvedValue(
      asAny({
        id: 't1',
        schema: {},
        modelName: 'm',
        validationInstructions: 'x',
      }),
    )
    send.mockResolvedValue(reply('{"isValid":false,"reason":"nope"}'))
    const current = asAny({ id: 'd1', status: 'approved' })
    save.mockResolvedValue({ changed: false, document: current })
    const res = await processAndSaveDocument('d1', { runId: 'r1' })
    expect(res.discarded).toBe(true)
    expect(res.document).toBe(current)
    expect(triggerWebhookAsync).not.toHaveBeenCalled()
  })

  it('validation and extraction share one deadline signal', async () => {
    vi.mocked(getDocumentType).mockResolvedValue(
      asAny({
        id: 't1',
        schema: {},
        modelName: 'm',
        validationInstructions: 'x',
      }),
    )
    send
      .mockResolvedValueOnce(reply('{"isValid":true}'))
      .mockResolvedValueOnce(reply('{"a":1}'))
    save.mockResolvedValue({ changed: true, document: asAny({}) })
    await processAndSaveDocument('d1', { runId: 'r1' })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
    expect(send.mock.calls[0][1].signal).toBe(send.mock.calls[1][1].signal)
  })

  it('an aborted validation call fails the run instead of proceeding', async () => {
    vi.mocked(getDocumentType).mockResolvedValue(
      asAny({
        id: 't1',
        schema: {},
        modelName: 'm',
        validationInstructions: 'x',
      }),
    )
    send.mockImplementation(async (_req, opts) => {
      // simulate the deadline having fired
      Object.defineProperty(opts.signal, 'aborted', { value: true })
      throw new Error('aborted')
    })
    await expect(processAndSaveDocument('d1', { runId: 'r1' })).rejects.toThrow(
      'aborted',
    )
    expect(send).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
  })
})
