# Reprocessing and approvals

How to approve, cancel and re-extract documents without losing work, and what downstream systems hear about it.

## What "Extraction in progress" means

When the AI starts extracting a document, DocProc marks it as in progress. You'll see a banner on the review screen:

> Extraction in progress since 10:42. Its result is saved only if you don't approve or cancel first.

The banner goes away when the extraction finishes, is cancelled, or the document is approved. If something crashes and nothing ever clears the marker, DocProc treats it as abandoned after **10 minutes**, and the document is free again. Closing the tab while a stream is running also frees it right away.

An interrupted extraction saves nothing. Whether you close the tab, click **Stop**, or the extraction hits its 9-minute limit, the document keeps its previous data and status, even if part of the result was already on screen, and you can click **Process** again at once.

While a document is in progress you can still review it, edit it and approve it. Nothing is locked.

## Approve a document while it's still extracting

Click **Approve anyway**. The extraction is stopped, your current data is approved, and the banner clears. A result that arrives late is thrown away and can never undo your approval.

**Approve anyway** isn't offered when there's no extracted data yet. Wait for some data, or cancel first.

## Cancel an extraction

Click **Cancel extraction** when the AI is stuck or you'd rather fill the document in by hand. The document goes back to being idle with whatever data it had before. Editing and saving the data by hand cancels a running extraction too, so a late result can't overwrite what you typed. So does any status change you make yourself (approve, reject, reset to pending), so a late result can't overwrite your decision.

Use **Approve anyway** when the data on screen is good. Use **Cancel extraction** when you want to start over or enter data yourself.

## Reprocess an approved document

Approved documents are protected. To extract again, click **Process** and confirm:

> Unapprove and reprocess? Downstream systems will be told the approval is withdrawn.

The document becomes *processed* again, the extraction runs, and you review and approve it as usual. Downstream systems receive `document.unapproved` when you confirm, and `document.approved` again when you approve the new result.

Documents that are *processed* or *rejected* can be reprocessed without a confirm.

## When a result is "discarded"

If an extraction finishes after you approved, cancelled or hand-edited the document, DocProc doesn't save it. The app shows "Extraction finished after the document was approved or cancelled; its result was not saved." Your approved or edited data stays exactly as it was. Over the API and MCP the same thing is reported as `discarded: true`.

## Using the API

Examples use `$DOCPROC_URL` (your server) and `$API_KEY` (the server's `API_KEY`, sent as `x-api-key`).

**Process a document** (waits for the result):

```bash
curl -X POST "$DOCPROC_URL/api/process/$DOCUMENT_ID" \
  -H "x-api-key: $API_KEY" -H "Content-Type: application/json" \
  -d '{}'
```

**Reprocess an approved document** by adding `unapprove`. The same flag works on the stream (`POST /api/process/stream`, with `documentId` in the body) and on batches (`POST /api/batches`). Batches need a signed-in session; the API key doesn't work there. For a single document:

```bash
curl -X POST "$DOCPROC_URL/api/process/$DOCUMENT_ID" \
  -H "x-api-key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"unapprove": true}'
```

The response includes `extractedData`, `status` and `discarded`. If `discarded` is `true`, `extractedData` and `status` are what's actually saved.

**Cancel an extraction.** This endpoint needs a signed-in session, not the API key. Pass your session cookie: `$SESSION_COOKIE` is the `better-auth.session_token=…` cookie your browser holds after signing in (named `__Secure-better-auth.session_token` when the server runs on HTTPS), copied from the browser's developer tools.

```bash
curl -X POST "$DOCPROC_URL/api/documents/$DOCUMENT_ID/cancel-processing" \
  -H "Cookie: $SESSION_COOKIE"
```

It returns the document with the marker cleared.

**409 Conflict** means one of:

| Where | Message |
|-------|---------|
| Process, stream, or batch | `Document is approved. Reprocess with unapprove to re-extract; downstream systems will receive document.unapproved.` |
| Process, stream, or batch | `An extraction is already running for this document` |
| `PUT /api/documents/{id}` | `Document status changed while you were editing; reload and try again` (your edits weren't saved) |

For a conflict on a running extraction, cancel it or wait; the marker expires after 10 minutes.

Document responses carry `processingStartedAt` and `processingActive` (true while a fresh extraction is running).

**Bulk status.** `POST /api/documents/bulk-status` takes at most 100 ids and returns how many documents actually changed. It also needs a session.

## Using MCP (Claude)

`process_document` takes `unapprove: true` to reprocess an approved document. Its result includes `discarded`. `set_document_status` returns `updated`, `conflicts` (documents it couldn't change, each with an error) and `notFound`. There's no cancel tool; an unwanted extraction expires after 10 minutes.

## For webhook consumers

- Webhooks fire only when a status really changes. Approving an already-approved document, or two people approving at once, sends one `document.approved`.
- Bulk approve and unapprove now send webhooks too, one per document that changed.
- A document can be approved, unapproved and approved again. Treat `document.unapproved` as "undo what you did for this approval", and don't assume one `document.approved` per document.
- Reprocessing an approved document sends `document.unapproved`, then `document.processed`, then `document.approved` once someone approves the new result.
