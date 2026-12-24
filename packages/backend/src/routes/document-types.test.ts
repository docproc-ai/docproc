import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/db/document-operations', () => ({
  getDocumentsByType: vi.fn(),
}))
vi.mock('../lib/db/document-type-operations', () => ({
  createDocumentType: vi.fn(),
  deleteDocumentType: vi.fn(),
  getDocumentTypeBySlugOrId: vi.fn(),
  getDocumentTypes: vi.fn(),
  updateDocumentType: vi.fn(),
}))
vi.mock('../services/documents', () => ({ uploadDocuments: vi.fn() }))
vi.mock('../storage', () => ({ storage: { delete: vi.fn() } }))
vi.mock('../middleware/auth', () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next()
  return {
    requireAuth: pass,
    requireApiKeyOrAuth: pass,
    requirePermission: () => pass,
  }
})

import {
  createDocumentType,
  getDocumentTypeBySlugOrId,
  updateDocumentType,
} from '../lib/db/document-type-operations'
import { ServiceError } from '../services/errors'
import { documentTypesRoutes } from './document-types'

// biome-ignore lint/suspicious/noExplicitAny: test fixtures
const asAny = (v: unknown) => v as any

const json = (method: string, body: unknown) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(getDocumentTypeBySlugOrId).mockResolvedValue(asAny({ id: 'id1' }))
})

describe('PUT /{slugOrId}', () => {
  it('passes category and tags to updateDocumentType', async () => {
    vi.mocked(updateDocumentType).mockResolvedValue(asAny({ id: 'id1' }))
    const res = await documentTypesRoutes.request(
      '/t1',
      json('PUT', { category: 'HR', tags: ['a'] }),
    )
    expect(res.status).toBe(200)
    expect(updateDocumentType).toHaveBeenCalledWith(
      'id1',
      expect.objectContaining({ category: 'HR', tags: ['a'] }),
    )
  })

  it('maps ServiceError invalid to 400 with the message', async () => {
    vi.mocked(updateDocumentType).mockRejectedValue(
      new ServiceError('invalid', 'A document type can have at most 20 tags'),
    )
    const res = await documentTypesRoutes.request(
      '/t1',
      json('PUT', { tags: ['a'] }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'A document type can have at most 20 tags',
    })
  })

  it('keeps 500 for other errors', async () => {
    vi.mocked(updateDocumentType).mockRejectedValue(new Error('boom'))
    const res = await documentTypesRoutes.request(
      '/t1',
      json('PUT', { tags: ['a'] }),
    )
    expect(res.status).toBe(500)
  })
})

describe('POST /', () => {
  it('passes category and tags to createDocumentType', async () => {
    vi.mocked(createDocumentType).mockResolvedValue(asAny({ id: 'id1' }))
    const res = await documentTypesRoutes.request(
      '/',
      json('POST', { name: 'N', schema: {}, category: 'HR', tags: ['a'] }),
    )
    expect(res.status).toBe(201)
    expect(createDocumentType).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'HR', tags: ['a'] }),
    )
  })

  it('maps ServiceError invalid to 400 with the message', async () => {
    vi.mocked(createDocumentType).mockRejectedValue(
      new ServiceError('invalid', 'Category too long'),
    )
    const res = await documentTypesRoutes.request(
      '/',
      json('POST', { name: 'N', schema: {}, category: 'x' }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Category too long' })
  })
})
