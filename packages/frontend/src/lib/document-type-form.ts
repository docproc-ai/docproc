import { normalizeCategory, normalizeTags } from '@docproc/backend/src/lib/tags'
import type { JsonSchema } from '@/components/schema-builder'
import type { WebhookConfig } from '@/components/webhook-config'

export interface SavedDocumentType {
  name: string
  validationInstructions?: string | null
  modelName?: string | null
  slugPattern?: string | null
  schema: unknown
  webhookConfig?: unknown
  category?: string | null
  tags?: string[] | null
}

export interface DocumentTypeFormData {
  name: string
  validationInstructions: string
  modelName: string
  slugPattern: string
  schema: JsonSchema
  webhookConfig: WebhookConfig | null
  category: string
  tags: string[]
}

/** Form state as DocumentTypeForm builds it from `initialData`. */
export function formFromSaved(saved: SavedDocumentType): DocumentTypeFormData {
  return {
    name: saved.name,
    validationInstructions: saved.validationInstructions || '',
    modelName: saved.modelName || '',
    slugPattern: saved.slugPattern || '',
    schema: saved.schema as JsonSchema,
    webhookConfig: (saved.webhookConfig as WebhookConfig | null) || null,
    category: saved.category || '',
    tags: saved.tags ?? [],
  }
}

export function documentTypeFormChanged(
  saved: SavedDocumentType,
  form: DocumentTypeFormData,
): boolean {
  return (
    form.name !== saved.name ||
    (form.validationInstructions || '') !==
      (saved.validationInstructions || '') ||
    (form.modelName || '') !== (saved.modelName || '') ||
    (form.slugPattern || '') !== (saved.slugPattern || '') ||
    JSON.stringify(form.schema) !== JSON.stringify(saved.schema) ||
    JSON.stringify(form.webhookConfig) !==
      JSON.stringify(saved.webhookConfig || null) ||
    normalizeCategory(form.category) !== (saved.category ?? null) ||
    JSON.stringify(normalizeTags(form.tags)) !==
      JSON.stringify(normalizeTags(saved.tags ?? []))
  )
}
