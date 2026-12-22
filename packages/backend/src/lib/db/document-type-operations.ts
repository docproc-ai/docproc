/**
 * Core database operations for document types
 * Context-free - can be called from API routes or background jobs
 */

import { and, asc, count, desc, eq, isNotNull, ne, sql } from 'drizzle-orm'
import { db } from '../../db'
import type {
  DocumentTypeInsert,
  DocumentTypeSelect,
} from '../../db/schema/app'
import { document, documentType } from '../../db/schema/app'
import { ServiceError } from '../../services/errors'
import { generateSlug } from '../generate-slug'
import {
  categoryError,
  normalizeCategory,
  normalizeTags,
  resolveCategory,
  tagsError,
} from '../tags'
import {
  createSafeWebhookConfig,
  type DocumentWebhookConfig,
  decryptWebhookConfig,
  encryptWebhookConfig,
  mergeWebhookConfigs,
} from '../webhook-encryption'

export type { DocumentTypeSelect, DocumentTypeInsert }

export interface CreateDocumentTypeData {
  name: string
  schema: Record<string, unknown>
  webhookConfig?: Record<string, unknown> | null
  validationInstructions?: string | null
  modelName?: string | null
  slugPattern?: string | null
  category?: string | null
  tags?: string[]
  createdBy?: string | null
}

export interface UpdateDocumentTypeData {
  name?: string
  schema?: Record<string, unknown>
  webhookConfig?: Record<string, unknown> | null
  validationInstructions?: string | null
  modelName?: string | null
  slugPattern?: string | null
  category?: string | null
  tags?: string[]
  updatedBy?: string | null
}

export interface DocumentTypeWithCount extends DocumentTypeSelect {
  documentCount: number
  statusCounts: {
    pending: number
    processed: number
    approved: number
    rejected: number
  }
}

/**
 * Get all document types with document counts
 * Returns safe webhook config (sensitive values masked)
 */
export async function getDocumentTypes(): Promise<DocumentTypeWithCount[]> {
  const documentTypes = await db
    .select()
    .from(documentType)
    .orderBy(asc(documentType.createdAt))

  const typesWithCounts = await Promise.all(
    documentTypes.map(async (type) => {
      const [countResult] = await db
        .select({ count: count() })
        .from(document)
        .where(eq(document.documentTypeId, type.id))

      // Get counts by status
      const statusCountsRaw = await Promise.all([
        db
          .select({ count: count() })
          .from(document)
          .where(
            and(
              eq(document.documentTypeId, type.id),
              eq(document.status, 'pending'),
            ),
          ),
        db
          .select({ count: count() })
          .from(document)
          .where(
            and(
              eq(document.documentTypeId, type.id),
              eq(document.status, 'processed'),
            ),
          ),
        db
          .select({ count: count() })
          .from(document)
          .where(
            and(
              eq(document.documentTypeId, type.id),
              eq(document.status, 'approved'),
            ),
          ),
        db
          .select({ count: count() })
          .from(document)
          .where(
            and(
              eq(document.documentTypeId, type.id),
              eq(document.status, 'rejected'),
            ),
          ),
      ])

      // Return with safe webhook config (sensitive values masked)
      const safeWebhookConfig = type.webhookConfig
        ? createSafeWebhookConfig(type.webhookConfig as DocumentWebhookConfig)
        : null

      return {
        ...type,
        webhookConfig: safeWebhookConfig,
        documentCount: countResult?.count ?? 0,
        statusCounts: {
          pending: statusCountsRaw[0][0]?.count ?? 0,
          processed: statusCountsRaw[1][0]?.count ?? 0,
          approved: statusCountsRaw[2][0]?.count ?? 0,
          rejected: statusCountsRaw[3][0]?.count ?? 0,
        },
      }
    }),
  )

  return typesWithCounts
}

/**
 * Get a single document type by ID
 * Returns safe webhook config (sensitive values masked) by default
 */
export async function getDocumentType(
  id: string,
  options?: { includeDecryptedWebhook?: boolean },
): Promise<DocumentTypeSelect | null> {
  const [result] = await db
    .select()
    .from(documentType)
    .where(eq(documentType.id, id))

  if (!result) return null

  // Return with appropriate webhook config
  if (options?.includeDecryptedWebhook) {
    // For internal use (webhook triggering) - decrypt sensitive values
    const decryptedConfig = result.webhookConfig
      ? decryptWebhookConfig(result.webhookConfig as DocumentWebhookConfig)
      : null
    return { ...result, webhookConfig: decryptedConfig }
  }

  // Default: return safe config for API responses
  const safeConfig = result.webhookConfig
    ? createSafeWebhookConfig(result.webhookConfig as DocumentWebhookConfig)
    : null
  return { ...result, webhookConfig: safeConfig }
}

/**
 * Get a document type by ID with raw (encrypted) webhook config
 * Used for merging during updates
 */
export async function getDocumentTypeRaw(
  id: string,
): Promise<DocumentTypeSelect | null> {
  const [result] = await db
    .select()
    .from(documentType)
    .where(eq(documentType.id, id))

  return result || null
}

/**
 * Get a document type by slug
 * Returns safe webhook config (sensitive values masked)
 */
export async function getDocumentTypeBySlug(
  slug: string,
): Promise<DocumentTypeSelect | null> {
  const [result] = await db
    .select()
    .from(documentType)
    .where(eq(documentType.slug, slug))

  if (!result) return null

  const safeConfig = result.webhookConfig
    ? createSafeWebhookConfig(result.webhookConfig as DocumentWebhookConfig)
    : null
  return { ...result, webhookConfig: safeConfig }
}

/**
 * Get a document type by slug or ID
 * Tries slug first, falls back to UUID if it looks like one
 * Returns safe webhook config (sensitive values masked)
 */
export async function getDocumentTypeBySlugOrId(
  slugOrId: string,
): Promise<DocumentTypeSelect | null> {
  // UUID v4 pattern
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

  // If it looks like a UUID, try by ID first
  if (uuidPattern.test(slugOrId)) {
    const byId = await getDocumentType(slugOrId)
    if (byId) return byId
  }

  // Otherwise try by slug
  return getDocumentTypeBySlug(slugOrId)
}

function validTags(raw: string[]): string[] {
  const tags = normalizeTags(raw)
  const error = tagsError(tags)
  if (error) throw new ServiceError('invalid', error)
  return tags
}

type Executor = Pick<typeof db, 'select'>

/**
 * Validates a category and picks its stored spelling. `existing` is the
 * distinct categories of other types, most-used spelling first.
 */
async function resolveCategoryInput(
  executor: Executor,
  raw: string | null,
  ownId: string | null,
  own: string | null,
) {
  const input = normalizeCategory(raw)
  const error = categoryError(input)
  if (error) throw new ServiceError('invalid', error)
  const rows = await executor
    .select({ category: documentType.category })
    .from(documentType)
    .where(
      ownId
        ? and(isNotNull(documentType.category), ne(documentType.id, ownId))
        : isNotNull(documentType.category),
    )
    .groupBy(documentType.category)
    .orderBy(desc(count()), asc(documentType.category))
  const existing = rows.flatMap((r) => (r.category ? [r.category] : []))
  return resolveCategory(input, own, existing)
}

/**
 * Create a new document type
 * Encrypts sensitive webhook header values before storing
 */
export async function createDocumentType(
  data: CreateDocumentTypeData,
): Promise<DocumentTypeSelect> {
  const slug = generateSlug(data.name)

  // Encrypt webhook config if provided
  const encryptedWebhookConfig = data.webhookConfig
    ? encryptWebhookConfig(
        data.webhookConfig as unknown as DocumentWebhookConfig,
      )
    : null

  const tags = validTags(data.tags ?? [])
  const { category } = await resolveCategoryInput(
    db,
    data.category ?? null,
    null,
    null,
  )

  const [result] = await db
    .insert(documentType)
    .values({
      name: data.name,
      slug,
      schema: data.schema,
      webhookConfig: encryptedWebhookConfig,
      validationInstructions: data.validationInstructions || null,
      modelName: data.modelName || null,
      slugPattern: data.slugPattern || null,
      category,
      tags,
      createdBy: data.createdBy || null,
    })
    .returning()

  // Return with safe config (masked sensitive values)
  const safeConfig = result.webhookConfig
    ? createSafeWebhookConfig(result.webhookConfig as DocumentWebhookConfig)
    : null
  return { ...result, webhookConfig: safeConfig }
}

/**
 * Update a document type
 * Merges webhook config to preserve encrypted values for unchanged sensitive headers
 */
export async function updateDocumentType(
  id: string,
  data: UpdateDocumentTypeData,
): Promise<DocumentTypeSelect | null> {
  const updateData: Partial<DocumentTypeInsert> & { updatedAt: Date } = {
    updatedAt: new Date(),
  }

  if (data.name !== undefined) updateData.name = data.name
  if (data.schema !== undefined) updateData.schema = data.schema

  // Handle webhook config merging
  if (data.webhookConfig !== undefined) {
    if (data.webhookConfig === null) {
      // Explicitly clearing webhook config
      updateData.webhookConfig = null
    } else {
      // Get existing encrypted config for merging
      const existing = await getDocumentTypeRaw(id)
      const existingConfig =
        existing?.webhookConfig as DocumentWebhookConfig | null

      // Merge: preserve existing encrypted values for unedited sensitive fields
      updateData.webhookConfig = mergeWebhookConfigs(
        existingConfig,
        data.webhookConfig as unknown as DocumentWebhookConfig,
      )
    }
  }

  if (data.validationInstructions !== undefined) {
    updateData.validationInstructions = data.validationInstructions
  }
  if (data.modelName !== undefined) updateData.modelName = data.modelName
  if (data.slugPattern !== undefined) updateData.slugPattern = data.slugPattern
  if (data.updatedBy !== undefined) updateData.updatedBy = data.updatedBy

  if (data.tags !== undefined) updateData.tags = validTags(data.tags)

  const result = await db.transaction(async (tx) => {
    let recase: { category: string } | null = null
    if (data.category !== undefined) {
      const [own] = await tx
        .select({ category: documentType.category })
        .from(documentType)
        .where(eq(documentType.id, id))
        .for('update')
      if (!own) return null
      const resolved = await resolveCategoryInput(
        tx,
        data.category,
        id,
        own.category,
      )
      updateData.category = resolved.category
      if (resolved.recase && resolved.category)
        recase = { category: resolved.category }
    }

    if (recase) {
      await tx
        .update(documentType)
        .set({ category: recase.category })
        .where(sql`lower(${documentType.category}) = lower(${recase.category})`)
    }

    const [row] = await tx
      .update(documentType)
      .set(updateData)
      .where(eq(documentType.id, id))
      .returning()
    return row
  })

  if (!result) return null

  // Return with safe config (masked sensitive values)
  const safeConfig = result.webhookConfig
    ? createSafeWebhookConfig(result.webhookConfig as DocumentWebhookConfig)
    : null
  return { ...result, webhookConfig: safeConfig }
}

/**
 * Delete a document type and all its documents
 * Note: Files must be deleted separately via storage
 */
export async function deleteDocumentType(id: string): Promise<void> {
  // First delete all documents of this type
  // Note: This doesn't delete the actual files - that must be handled separately
  await db.delete(document).where(eq(document.documentTypeId, id))

  // Then delete the document type
  await db.delete(documentType).where(eq(documentType.id, id))
}
