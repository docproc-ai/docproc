import { OpenRouter } from '@openrouter/sdk'
import { jsonrepair } from 'jsonrepair'
import { storage } from '../../storage'
import { type DocumentSelect, getDocument } from '../db/document-operations'
import { PROCESSING_STALE_MS, saveRunResult } from '../db/document-status'
import { getDocumentType } from '../db/document-type-operations'
import { generateSlugFromPattern } from '../slug-template'
import { triggerWebhookAsync } from '../webhooks'
import {
  getFileExtension,
  getMimeType,
  getModelForProcessing,
  getSystemPrompt,
  type ProcessingOptions,
  type ProcessingResult,
  type ValidationResult,
} from './shared'

/** One deadline per run, ending just before its marker would be considered stale. */
const runDeadline = () => AbortSignal.timeout(PROCESSING_STALE_MS - 60_000)

// Initialize OpenRouter client (for non-streaming)
const openrouter = new OpenRouter({
  apiKey: process.env.OPENROUTER_API_KEY,
})

/**
 * Build message content for OpenRouter chat API
 * Handles both images and PDFs using base64 encoding
 */
function buildMessageContent(
  fileBuffer: Buffer,
  filename: string,
  schema: Record<string, unknown>,
): Array<
  | { type: 'text'; text: string }
  | { type: 'image_url'; imageUrl: { url: string } }
> {
  const extension = getFileExtension(filename)
  const mimeType = getMimeType(extension)
  const base64Data = fileBuffer.toString('base64')
  const dataUrl = `data:${mimeType};base64,${base64Data}`

  const content: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; imageUrl: { url: string } }
  > = [
    {
      type: 'text',
      text: `Please analyze the attached document and extract the data according to the provided schema.

Schema to follow:
${JSON.stringify(schema, null, 2)}

Remember: Output ONLY valid JSON that matches this schema. No explanatory text.`,
    },
    {
      type: 'image_url',
      imageUrl: {
        url: dataUrl,
      },
    },
  ]

  return content
}

/**
 * Validate if a document matches the expected document type
 * Returns early with isValid=true if no validation instructions are set
 */
export async function validateDocument(
  validationInstructions: string | null | undefined,
  fileBuffer: Buffer,
  filename: string,
  modelName: string,
  signal: AbortSignal = runDeadline(),
): Promise<ValidationResult> {
  // Skip validation if no instructions provided
  if (!validationInstructions?.trim()) {
    return { isValid: true }
  }

  const extension = getFileExtension(filename)
  const mimeType = getMimeType(extension)
  const base64Data = fileBuffer.toString('base64')
  const dataUrl = `data:${mimeType};base64,${base64Data}`

  try {
    const result = await openrouter.chat.send(
      {
        model: modelName,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Validate if this document matches the expected type.

${validationInstructions}

Respond with a JSON object containing:
- "isValid": boolean (true if document matches, false otherwise)
- "reason": string (explanation of your assessment)

Output ONLY valid JSON. No explanatory text.`,
              },
              {
                type: 'image_url',
                imageUrl: {
                  url: dataUrl,
                },
              },
            ],
          },
        ],
        stream: false,
      },
      { signal },
    )

    const messageContent = result.choices[0]?.message?.content
    const responseText =
      typeof messageContent === 'string' ? messageContent : ''
    const repairedJson = jsonrepair(responseText.trim())
    const validationResult = JSON.parse(repairedJson) as ValidationResult

    return validationResult
  } catch (error) {
    // A run that hit its deadline must stop, not proceed to extraction
    if (signal.aborted) throw error
    console.error('Validation failed:', error)
    // On validation error, allow processing to continue
    return {
      isValid: true,
      reason: 'Validation check failed, proceeding with processing',
    }
  }
}

/**
 * Process a single document and extract structured data
 */
export async function processDocument(
  documentId: string,
  options: ProcessingOptions & { runId: string; signal?: AbortSignal },
): Promise<ProcessingResult & { discardedRejection?: DocumentSelect | null }> {
  const {
    skipValidation = false,
    overrideModel,
    runId,
    signal = runDeadline(),
  } = options

  // Get the document
  const doc = await getDocument(documentId)
  if (!doc) {
    throw new Error('Document not found')
  }

  // Get the document type
  const docType = await getDocumentType(doc.documentTypeId)
  if (!docType) {
    throw new Error('Document type not found')
  }

  const schema = docType.schema as Record<string, unknown>
  const modelName = getModelForProcessing(docType.modelName, overrideModel)

  // Load document file from storage
  const { buffer: fileBuffer } = await storage.download(doc.storagePath)

  // Validate document type if validation instructions exist
  let validation: ValidationResult | undefined
  if (!skipValidation) {
    validation = await validateDocument(
      docType.validationInstructions,
      fileBuffer,
      doc.filename,
      modelName,
      signal,
    )

    if (!validation.isValid) {
      // Save rejection (guarded: no-op if approved or this run was superseded)
      const rejection = await saveRunResult(documentId, runId, {
        status: 'rejected',
        rejectionReason:
          validation.reason || 'Document does not match expected type',
      })
      if (!rejection.changed) {
        console.warn(`[processing] result discarded for ${documentId}`)
        return { data: {}, validation, discardedRejection: rejection.document }
      }

      throw new Error(
        `Document validation failed: ${validation.reason || 'Document does not match expected type'}`,
      )
    }
  }

  // Build message content
  const userMessageContent = buildMessageContent(
    fileBuffer,
    doc.filename,
    schema,
  )

  // Call OpenRouter API
  const result = await openrouter.chat.send(
    {
      model: modelName,
      messages: [
        {
          role: 'system',
          content: getSystemPrompt(),
        },
        {
          role: 'user',
          content: userMessageContent,
        },
      ],
      stream: false,
    },
    { signal },
  )

  // Parse the response
  const responseContent = result.choices[0]?.message?.content
  const responseText =
    typeof responseContent === 'string' ? responseContent : ''

  let extractedData: Record<string, unknown>
  try {
    const repairedJson = jsonrepair(responseText.trim())
    extractedData = JSON.parse(repairedJson)
  } catch (parseError) {
    console.error(
      'Failed to parse JSON response for document:',
      documentId,
      parseError,
    )
    console.error('Raw response text:', responseText)
    throw new Error('Model returned invalid JSON')
  }

  return { data: extractedData, validation }
}

/**
 * Process a document and save results to database
 * Main entry point for document processing
 */
export async function processAndSaveDocument(
  documentId: string,
  options: ProcessingOptions & { runId: string },
): Promise<{
  data: Record<string, unknown>
  document: DocumentSelect | null
  discarded: boolean
}> {
  // Get document type to capture schema snapshot
  const doc = await getDocument(documentId)
  if (!doc) {
    throw new Error('Document not found')
  }

  const docType = await getDocumentType(doc.documentTypeId)
  if (!docType) {
    throw new Error('Document type not found')
  }

  const { data, validation, discardedRejection } = await processDocument(
    documentId,
    { ...options, signal: runDeadline() },
  )
  if (discardedRejection !== undefined) {
    return { data, document: discardedRejection, discarded: true }
  }

  // Generate slug if document doesn't have one and document type has a pattern
  let slug: string | null = null
  if (!doc.slug && docType.slugPattern) {
    slug = generateSlugFromPattern(docType.slugPattern, data, doc.id)
  }

  // Save only while this run still holds the ticket and the document isn't approved
  const { changed, document: savedDoc } = await saveRunResult(
    documentId,
    options.runId,
    {
      extractedData: data,
      status: 'processed',
      schemaSnapshot: docType.schema as Record<string, unknown>,
      ...(slug && { slug }),
    },
  )

  // Validation rejection is already handled in processDocument
  if (validation && !validation.isValid) {
    throw new Error(
      `Document validation failed: ${validation.reason || 'Document does not match expected type'}`,
    )
  }

  if (!changed) {
    console.warn(`[processing] result discarded for ${documentId}`)
    return { data, document: savedDoc, discarded: true }
  }

  if (savedDoc) {
    triggerWebhookAsync(docType.id, savedDoc, 'document.processed')
  }

  return { data, document: savedDoc, discarded: false }
}

/**
 * Prepare document data for streaming without starting the stream
 * Returns all context needed to call streamText in the route handler
 */
export async function prepareDocumentForStreaming(
  documentId: string,
  options: ProcessingOptions & { runId: string; signal?: AbortSignal },
): Promise<{
  schema: Record<string, unknown>
  modelName: string
  systemPrompt: string
  messages: Array<{
    role: 'user'
    content: Array<
      { type: 'text'; text: string } | { type: 'image'; image: string }
    >
  }>
  documentId: string
  /** Set when validation rejected the document but the guarded save was discarded. */
  discardedRejection?: DocumentSelect | null
  updateDocumentOnComplete: (
    data: Record<string, unknown>,
  ) => Promise<{ discarded: boolean; document: DocumentSelect | null }>
}> {
  const {
    skipValidation = false,
    overrideModel,
    runId,
    signal = runDeadline(),
  } = options

  // Get the document
  const doc = await getDocument(documentId)
  if (!doc) {
    throw new Error('Document not found')
  }

  // Get the document type
  const docType = await getDocumentType(doc.documentTypeId)
  if (!docType) {
    throw new Error('Document type not found')
  }

  const schema = docType.schema as Record<string, unknown>
  const modelName = getModelForProcessing(docType.modelName, overrideModel)

  // Load document file from storage
  const { buffer: fileBuffer } = await storage.download(doc.storagePath)

  // Validate document type if validation instructions exist
  if (!skipValidation) {
    const validation = await validateDocument(
      docType.validationInstructions,
      fileBuffer,
      doc.filename,
      modelName,
      signal,
    )

    if (!validation.isValid) {
      const rejection = await saveRunResult(documentId, runId, {
        status: 'rejected',
        rejectionReason:
          validation.reason || 'Document does not match expected type',
      })
      if (!rejection.changed) {
        console.warn(`[processing] result discarded for ${documentId}`)
        return {
          schema,
          modelName,
          systemPrompt: getSystemPrompt(),
          messages: [],
          documentId,
          discardedRejection: rejection.document,
          updateDocumentOnComplete: async () => ({
            discarded: true,
            document: rejection.document,
          }),
        }
      }

      throw new Error(
        `Document validation failed: ${validation.reason || 'Document does not match expected type'}`,
      )
    }
  }

  // Build message content for AI SDK format
  const extension = getFileExtension(doc.filename)
  const mimeType = getMimeType(extension)
  const base64Data = fileBuffer.toString('base64')
  const dataUrl = `data:${mimeType};base64,${base64Data}`

  return {
    schema,
    modelName,
    systemPrompt: getSystemPrompt(),
    messages: [
      {
        role: 'user' as const,
        content: [
          {
            type: 'text' as const,
            text: `Please analyze the attached document and extract the data according to the provided schema.`,
          },
          {
            type: 'image' as const,
            image: dataUrl,
          },
        ],
      },
    ],
    documentId,
    updateDocumentOnComplete: async (data: Record<string, unknown>) => {
      // Generate slug if document doesn't have one and document type has a pattern
      let slug: string | null = null
      if (!doc.slug && docType.slugPattern) {
        slug = generateSlugFromPattern(docType.slugPattern, data, doc.id)
      }

      const { changed, document: savedDoc } = await saveRunResult(
        documentId,
        runId,
        {
          extractedData: data,
          status: 'processed',
          schemaSnapshot: schema,
          ...(slug && { slug }),
        },
      )

      if (!changed) {
        console.warn(`[processing] result discarded for ${documentId}`)
        return { discarded: true, document: savedDoc }
      }
      if (savedDoc) {
        triggerWebhookAsync(docType.id, savedDoc, 'document.processed')
      }
      return { discarded: false, document: savedDoc }
    },
  }
}
