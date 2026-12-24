# Document Processing

## Overview

DocProc uses AI vision models to extract structured data from documents. Processing can be triggered for single documents or in batches, with real-time progress streaming via Server-Sent Events (SSE).

## Processing Architecture

```mermaid
flowchart TB
    subgraph Client
        UI[Browser UI]
        API_CLIENT[API Client]
    end

    subgraph API Layer
        SINGLE[/api/jobs/process-single]
        BATCH[/api/jobs/batch-process]
        SSE[/api/jobs/events SSE]
    end

    subgraph Queue Layer
        REDIS[(Redis)]
        BULLMQ[BullMQ Queue]
    end

    subgraph Worker Layer
        WORKER[Document Worker]
        PROCESSOR[AI Processor]
    end

    subgraph External
        ANTHROPIC[Anthropic API]
        OPENROUTER[OpenRouter API]
    end

    subgraph Data Layer
        DB[(PostgreSQL)]
        STORAGE[(File Storage)]
    end

    UI --> SINGLE
    UI --> BATCH
    UI <-.-> SSE
    API_CLIENT --> SINGLE
    API_CLIENT --> BATCH

    SINGLE --> BULLMQ
    BATCH --> BULLMQ
    BULLMQ <--> REDIS

    BULLMQ --> WORKER
    WORKER --> PROCESSOR
    PROCESSOR --> ANTHROPIC
    PROCESSOR --> OPENROUTER

    WORKER --> DB
    WORKER --> STORAGE
    WORKER -.-> SSE
```

## Processing Flow

### Single Document

```mermaid
sequenceDiagram
    participant UI
    participant API
    participant Queue
    participant Worker
    participant AI
    participant DB

    UI->>API: POST /api/jobs/process-single
    API->>Queue: Add job (process-doc-{id})
    Queue-->>API: Job ID
    API-->>UI: { jobId, documentId }

    UI->>API: GET /api/jobs/events?jobId=xxx (SSE)

    Worker->>Queue: Poll for jobs
    Queue-->>Worker: Job payload

    Worker->>DB: Load document & schema
    DB-->>Worker: Document, DocumentType

    opt Validation Enabled
        Worker->>AI: Validate document type
        AI-->>Worker: { valid: true/false, reason }
        alt Invalid
            Worker->>DB: Update status: rejected
            Worker-->>UI: SSE: failed
        end
    end

    Worker->>AI: Extract structured data (streaming)
    loop Streaming
        AI-->>Worker: Partial data
        Worker-->>UI: SSE: progress
    end
    AI-->>Worker: Complete data

    Worker->>DB: Save extractedData
    Worker->>DB: Update status: processed
    Worker-->>UI: SSE: completed
```

### Batch Processing

```mermaid
sequenceDiagram
    participant UI
    participant API
    participant Queue
    participant Worker
    participant AI
    participant DB

    UI->>API: POST /api/jobs/batch-process
    API->>API: Generate batch ID
    API->>Queue: Add jobs for each document
    Queue-->>API: Job IDs
    API-->>UI: { batchId, jobIds, totalCount }

    UI->>API: GET /api/jobs/events?batchId=xxx (SSE)

    loop For each document
        Worker->>Queue: Get next job
        Queue-->>Worker: Job payload

        Worker->>DB: Load document
        Worker->>AI: Process document
        AI-->>Worker: Extracted data
        Worker->>DB: Save result

        Worker-->>UI: SSE: progress (completed: N, failed: M)
    end

    Worker-->>UI: SSE: completed (all done)
```

## Job Queue

### Technology

- **Queue**: BullMQ v5.61.0
- **Backend**: Redis (via `VALKEY_URL` or `REDIS_URL`)
- **Job Persistence**: 24h completed, 7d failed

### Job Structure

```typescript
interface ProcessingJob {
  documentId: string
  documentTypeId: string
  schema: JsonSchema
  userId: string
  userName: string
  overrideModel?: string
  skipValidation?: boolean
  batchId?: string
  enableStreaming?: boolean
}
```

### Job ID Format

- Single: `process-doc-{documentId}`
- Batch: Jobs share `batchId` in data

### Concurrency

Default: 5 concurrent jobs per worker

## AI Extraction

### System Prompt

```typescript
const systemPrompt = `You are a document extraction assistant.
Today's date is ${new Date().toLocaleDateString()}.

Extract structured data from the document according to the provided schema.
Be precise and extract only what is visible in the document.
For dates, use ISO 8601 format (YYYY-MM-DD).
For numbers, use plain numeric values without currency symbols.`
```

### Request Structure

```typescript
{
  model: "claude-3-5-sonnet-20241022",
  messages: [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: [
        { type: "file", data: fileBuffer, mimeType: "application/pdf" },
        { type: "text", text: "Extract data according to this schema: ..." }
      ]
    }
  ],
  output: {
    schema: jsonSchema
  }
}
```

### Streaming Response

AI responses are streamed for real-time progress:

```typescript
for await (const chunk of streamObject(request)) {
  // Broadcast partial data via SSE
  await job.updateProgress({
    partialData: chunk.object,
    stage: 'extracting'
  })
}
```

### JSON Repair

Malformed JSON responses are automatically repaired:

```typescript
import { jsonrepair } from 'jsonrepair'

const repaired = jsonrepair(malformedJson)
const data = JSON.parse(repaired)
```

## Document Validation

Optional pre-extraction validation to ensure document matches expected type.

### Configuration

Set `validationInstructions` on DocumentType:

```
Validate that this document is an invoice. Check for:
- Invoice number
- Date
- Vendor information
- Line items
- Total amount

Reject if document is a quote, receipt, or other type.
```

### Validation Response

```typescript
interface ValidationResult {
  valid: boolean
  reason?: string  // Only if invalid
}
```

### Handling Invalid Documents

```mermaid
flowchart TD
    A[Validation Result] --> B{Valid?}
    B -->|Yes| C[Continue to Extraction]
    B -->|No| D[Save Rejection Reason]
    D --> E[Set Status: rejected]
    E --> F[Skip Extraction]
```

## Server-Sent Events (SSE)

### Endpoint

```http
GET /api/jobs/events?jobId=xxx
GET /api/jobs/events?batchId=yyy
```

### Event Types

```typescript
// Connection established
{ type: 'connected', jobId: string }

// Processing progress
{
  type: 'progress',
  documentId: string,
  progressData: {
    partialData: object,
    stage: 'validating' | 'extracting',
    progress: number  // 0-100
  }
}

// Job completed successfully
{
  type: 'completed',
  documentId: string,
  data: object
}

// Job failed
{
  type: 'failed',
  documentId: string,
  error: string
}

// Batch progress (batch mode only)
{
  type: 'batch-progress',
  batchId: string,
  completed: number,
  failed: number,
  total: number
}
```

### Keep-Alive

SSE connection sends ping every 30 seconds to prevent timeout.

## Job Status Queries

### Get Job Status

```http
GET /api/jobs/status?jobIds=job1,job2,job3
```

**Response**:
```json
[
  {
    "jobId": "process-doc-xxx",
    "documentId": "uuid",
    "status": "active",
    "progress": { "partialData": {...}, "stage": "extracting" },
    "progressPercent": 45
  }
]
```

### Status Values

| Status | Description |
|--------|-------------|
| `waiting` | In queue, not started |
| `active` | Currently processing |
| `completed` | Successfully finished |
| `failed` | Failed with error |
| `delayed` | Scheduled for later |
| `paused` | Queue paused |
| `not_found` | Job doesn't exist |

### Cross-Session Visibility

Jobs are visible across browser sessions. Poll `/api/jobs/by-documents` to see jobs started by other users:

```http
GET /api/jobs/by-documents?documentIds=id1,id2,id3
```

## Run Safety: Claim, Cancel, Unapprove, Discard

Document status is protected while an extraction runs. Every entry point (single process, stream, batch) first **claims** the document; only then does it create a job.

**Claim.** One conditional `UPDATE` sets `processing_run_id` (a fresh UUID, the run's ticket) and `processing_started_at = now()`. It succeeds only if the document is not approved and has no marker, or the marker is older than 10 minutes. Otherwise the request fails with **409 Conflict**:

- approved: `Document is approved. Reprocess with unapprove to re-extract; downstream systems will receive document.unapproved.`
- marker held: `An extraction is already running for this document`

A refused stream request returns a plain 409 before any job or WebSocket event exists. In a batch, the refused document's job is marked failed and the rest continue. Documents in status `processed` can be reprocessed; there is no longer a refusal for them.

**Unapprove.** `unapprove: true` (stream request, single-process request, batch request, MCP `process_document`) turns the claim into one `UPDATE` that moves an approved document to `processed` and takes the marker together. `document.unapproved` fires only if that row changed. Without the flag an approved document is never touched.

**Save.** Every result write (processed save, stream completion, validation rejection) is guarded by `status IS DISTINCT FROM 'approved'` **and** `processing_run_id = <this run>`, and clears the marker. If the guard fails the document was approved, cancelled, hand-edited or claimed by a newer run: the result is **discarded**, no webhook fires, and `[processing] result discarded` is logged. `document.processed` fires only when the save changed the row.

**Discarded reporting.**
- Single process (`POST /api/process/{documentId}`) returns `discarded: true` with the **saved** `extractedData` and `status`, never the unsaved result.
- The stream sends a `discarded` SSE event (payload: saved `extractedData` and `status`) instead of `complete`, then `done`.
- MCP `process_document` returns `discarded` in its result.
- The in-memory job ends `completed` with the note `discarded: document approved, cancelled or superseded during extraction`.

**Cancel.** `POST /api/documents/{id}/cancel-processing` (session auth, `document:update`) clears the marker, fails that run's active in-memory job (`Cancelled by user`, `job:failed` event) and returns the document. The run's later save is discarded. Cancelling a job or batch clears the markers of its in-flight documents too. An explicit human status change (approve, unapprove, reject, reset to pending, single or bulk) and a hand edit of the extracted data also cancel a running extraction. Job statuses `completed` and `failed` are final and can never move to another state.

**Release.** A run always frees its own marker (never a newer run's) on error, abort and parse failure. The stream route passes the client's disconnect signal to the model call, so closing the tab stops the run and frees the document at once. Every AI call also has a deadline of 9 minutes, so a run ends before its marker can expire. An interrupted run (client disconnect, Stop, or the deadline) saves nothing, even if part of the result had already streamed: its job fails with `Client disconnected` or `Extraction timed out` and the document keeps its previous state.

## Job Cancellation

### Cancel Single Job

```http
POST /api/jobs/cancel
Content-Type: application/json

{ "jobId": "process-doc-xxx" }
```

**Note**: This cancels a job that is waiting or already running. A running job's document marker is released, so its later save is discarded. To stop a document's extraction without knowing its job, use `POST /api/documents/{id}/cancel-processing` (see [Run Safety](#run-safety-claim-cancel-unapprove-discard)).

### Cancel Batch

```http
POST /api/jobs/cancel-batch
Content-Type: application/json

{ "batchId": "uuid" }
```

Cancels all waiting and running jobs in the batch and releases the markers of documents being extracted; their later saves are discarded.

## Model Override

Admin users can override the AI model per request:

```http
POST /api/jobs/process-single
Content-Type: application/json

{
  "documentId": "uuid",
  "documentTypeId": "uuid",
  "schema": {...},
  "model": "claude-opus-4-20250514"
}
```

**Permission**: Admin only. Non-admin requests silently ignore override.

## Force Processing

Skip validation for rejected documents:

```http
POST /api/jobs/process-single
Content-Type: application/json

{
  "documentId": "uuid",
  "documentTypeId": "uuid",
  "schema": {...},
  "skipValidation": true
}
```

Useful for:
- Reprocessing incorrectly rejected documents
- Testing extraction on edge cases

## Rate Limiting

Optional rate limiting for AI API calls:

```env
AI_RATE_LIMIT_ENABLED=true
AI_RATE_LIMIT_REQUESTS=100
AI_RATE_LIMIT_WINDOW_MS=3600000
```

**Implementation**: `src/lib/ai-rate-limit.ts`

## Error Handling

### Transient Errors

- Network timeouts
- API rate limits
- Temporary service unavailability

**Handling**: BullMQ automatic retry (3 attempts with exponential backoff)

### Permanent Errors

- Invalid document format
- Schema validation failure
- Authentication failure

**Handling**: Job marked failed, error saved, no retry

## File Locations

| Component | Path |
|-----------|------|
| Job Submission | `src/lib/jobs/submission.ts` |
| Queue Config | `src/lib/jobs/queue.ts` |
| Single Worker | `src/lib/jobs/workers/single-document-processor.ts` |
| Batch Worker | `src/lib/jobs/workers/batch-processor.ts` |
| AI Processor | `src/lib/document-processing/processor.ts` |
| SSE Endpoint | `src/app/api/jobs/events/route.ts` |
| Process API | `src/app/api/jobs/process-single/route.ts` |
