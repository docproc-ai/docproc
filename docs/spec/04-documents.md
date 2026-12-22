# Documents

## Overview

A **Document** represents an uploaded file (PDF or image) associated with a Document Type. Documents flow through a status workflow from upload to approval.

## Data Model

```typescript
interface Document {
  id: string                        // UUID
  documentTypeId: string            // FK to DocumentType
  status: DocumentStatus            // Workflow status
  filename: string                  // Original filename
  storagePath: string               // Relative path to file
  extractedData: object             // AI-extracted structured data
  schemaSnapshot: JsonSchema        // Schema at time of processing
  rejectionReason: string           // Reason for rejection
  createdAt: Date
  updatedAt: Date
  createdBy: string                 // User ID
  updatedBy: string                 // User ID
}

type DocumentStatus = 'pending' | 'processed' | 'approved' | 'rejected'
```

## Status Workflow

```mermaid
stateDiagram-v2
    [*] --> pending: Upload

    pending --> processed: AI Processing
    pending --> rejected: Validation Failed

    processed --> approved: User Approves
    processed --> rejected: User Rejects
    processed --> pending: User Clears

    approved --> processed: User Unapproves

    rejected --> pending: User Clears
    rejected --> processed: Force Process

    approved --> [*]: Final State
```

### Status Definitions

| Status | Description | Triggers |
|--------|-------------|----------|
| `pending` | Uploaded, awaiting processing | Upload, Clear action |
| `processed` | AI extraction complete, awaiting review | Processing complete |
| `approved` | Human verified and approved | User approval |
| `rejected` | Validation failed or user rejected | Validation fail, User rejection |

### Status Transitions

| From | To | Action | Webhook |
|------|-----|--------|---------|
| - | `pending` | Upload | `document.uploaded` |
| `pending` | `processed` | Processing | `document.processed` |
| `pending` | `rejected` | Validation fail | - |
| `processed` | `approved` | User approves | `document.approved` |
| `processed` | `rejected` | User rejects | - |
| `approved` | `processed` | User unapproves | `document.unapproved` |

### Safe Transitions

Every status change is one conditional `UPDATE ... WHERE <expected state> RETURNING`, so concurrent callers cannot overwrite each other and webhooks fire only for the call that really changed the row.

- **Approve** is guarded by `status IS DISTINCT FROM 'approved'` and fires `document.approved` only if a row changed. **Unapprove** is guarded by `status = 'approved'` and fires `document.unapproved` only if a row changed.
- A losing approve (already approved, or approved by someone else a moment ago) is not an error: it returns the current document and fires nothing.
- A `PUT` that carries edits besides `status` and loses the status guard returns **409** instead of silently dropping the edits. If the document is already in the requested status, the edits are still saved.
- Every explicit status change (approve, unapprove, reject, reset to pending; single, bulk or MCP `set_document_status`) clears the processing marker. Writing `extractedData` by hand (REST `PUT`, MCP `update_document_data`) clears it too. Either way any running extraction is cancelled, so a late result cannot overwrite the reviewer's decision or hand-entered data.
- Other transitions (for example `processed` to `rejected`) are guarded by `status IS DISTINCT FROM 'approved'` and fire no webhook.

### Processing Marker

Two nullable columns on `document` (migration `0009`) mark an extraction in flight:

| Column | Purpose |
|--------|---------|
| `processing_run_id` (uuid) | The run's ticket. A run may save its result only while it still owns this id. |
| `processing_started_at` (timestamptz) | Display and expiry. A marker older than 10 minutes (`PROCESSING_STALE_MS`) counts as abandoned. |

Both are set and compared in SQL using the database clock. Document responses include `processingStartedAt` and `processingActive` (true while the marker is fresh). See [Processing](./05-processing.md#run-safety-claim-cancel-unapprove-discard) for how runs claim, release and cancel it.

## Upload Flow

```mermaid
sequenceDiagram
    participant Client
    participant API
    participant Storage
    participant DB
    participant Webhook

    Client->>API: POST /api/documents (multipart/form-data)
    API->>API: Validate file type
    API->>API: Generate UUID filename
    API->>Storage: Write file to disk
    Storage-->>API: File path
    API->>DB: Insert document record
    DB-->>API: Document created
    API->>Webhook: Trigger document.uploaded
    API-->>Client: { id, filename, status: "pending" }
```

### Supported File Types

| Type | Extensions | MIME Types |
|------|------------|------------|
| PDF | `.pdf` | `application/pdf` |
| Images | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.tiff`, `.bmp` | `image/*` |

### Upload with Auto-Processing

```http
POST /api/document-types/:id/upload?autoProcess=true
Content-Type: multipart/form-data

files: [file1.pdf, file2.pdf, ...]
```

**Response**:
```json
{
  "success": true,
  "documentTypeId": "uuid",
  "results": [
    { "filename": "invoice.pdf", "success": true, "documentId": "uuid" }
  ],
  "jobIds": ["process-doc-xxx"],
  "batchId": "uuid",
  "summary": { "total": 2, "uploaded": 2, "failed": 0 }
}
```

## CRUD Operations

### Create Document

**Permission**: `document:create`

```http
POST /api/documents
Content-Type: multipart/form-data

file: (binary)
documentTypeId: uuid
```

### List Documents

**Permission**: `document:list`

```http
GET /api/documents?documentTypeId=uuid&page=1&pageSize=50&status=pending&search=invoice
```

**Query Parameters**:

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `documentTypeId` | string | required | Filter by document type |
| `page` | number | 1 | Page number (1-based) |
| `pageSize` | number | 50 | Items per page (max: 100) |
| `status` | string | all | Filter by status |
| `search` | string | - | Search filename |

**Response**:
```json
{
  "documents": [...],
  "pagination": {
    "page": 1,
    "pageSize": 50,
    "total": 142,
    "totalPages": 3
  }
}
```

### Get Document

**Permission**: `document:list`

```http
GET /api/documents/:id
```

### Update Document

**Permission**: `document:update`

```http
PUT /api/documents/:id
Content-Type: application/json

{
  "extractedData": { ... },
  "status": "approved",
  "schemaSnapshot": { ... }
}
```

### Delete Document

**Permission**: `document:delete`

```http
DELETE /api/documents/:id
```

**Note**: Also deletes the file from storage.

### Download File

**Permission**: `document:list`

```http
GET /api/documents/:id/file
```

**Response Headers**:
- `Content-Type`: Appropriate MIME type
- `Content-Disposition`: `inline; filename="original.pdf"`
- `ETag`: File hash for caching
- `Last-Modified`: File modification time

### Bulk Status Update

**Permission**: `document:update`

```http
POST /api/documents/bulk-status

{ "documentIds": ["uuid", "uuid"], "status": "approved" }
```

Bulk status changes use the same per-document transitions and webhook rules as a single change. `POST /api/documents/bulk-status` accepts at most **100** ids (duplicates are ignored) and returns the number of documents that **actually changed**. Webhooks for changed documents are delivered in the background, at most 5 at a time. A failure on one document is logged and does not stop the rest.

## Document Rotation

Rotate PDF pages or images.

```mermaid
sequenceDiagram
    participant UI
    participant API
    participant Storage
    participant DB

    UI->>API: POST /rotate { documentId, degrees: 90 }
    API->>Storage: Load file
    Storage-->>API: File buffer

    alt PDF File
        API->>API: Rotate all pages (pdf-lib)
    else Image File
        API->>API: Rotate image (sharp)
    end

    API->>Storage: Save rotated file
    API-->>UI: Success
    UI->>UI: Refresh viewer with cache-bust
```

**Supported Rotations**: Any multiple of 90 degrees

**Implementation**:
- PDFs: Uses `pdf-lib` to rotate all pages
- Images: Uses `sharp` for lossless rotation

## File Storage

### Current Implementation

Files are stored on the local filesystem.

```
data/documents/
├── a1b2c3d4-e5f6-7890-abcd-ef1234567890.pdf
├── b2c3d4e5-f6a7-8901-bcde-f12345678901.png
└── ...
```

### Path Resolution

```typescript
// Storage path is relative to DOCUMENT_STORAGE_DIR
const absolutePath = path.join(
  process.env.DOCUMENT_STORAGE_DIR || './data/documents',
  document.storagePath
)
```

### Future: Object Storage

See [Storage](./09-storage.md) for planned object storage migration.

## Filtering & Search

### Status Filter

```http
GET /api/documents?status=pending
GET /api/documents?status=processed
GET /api/documents?status=approved
GET /api/documents?status=rejected
GET /api/documents?status=all
```

### Filename Search

```http
GET /api/documents?search=invoice
```

Uses SQL `ILIKE` for case-insensitive partial matching.

### Combined Filters

```http
GET /api/documents?documentTypeId=xxx&status=pending&search=2024&page=1&pageSize=25
```

## UI Features

### Document Queue

- Checkbox multi-select
- Bulk actions (process, delete, status change)
- Status filter dropdown
- Search input
- Pagination controls
- Processing status indicators (spinner, clock)

### Document Processor

- Three-panel layout (queue, form, viewer)
- Resizable panels
- Unsaved changes protection
- Keyboard shortcuts

See [UI Components](./10-ui-components.md) for details.

## File Locations

| Component | Path |
|-----------|------|
| Schema | `src/db/schema/app.ts:25-48` |
| Server Actions | `src/lib/actions/document.ts` |
| API Routes | `src/app/api/documents/` |
| Storage Utils | `src/lib/storage.ts` |
| Queue Component | `src/components/document-queue.tsx` |
