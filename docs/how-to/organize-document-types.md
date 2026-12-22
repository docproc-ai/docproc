# Organize document types with categories and tags

How to group document types on the **Document Types** page, find them quickly, and keep them tidy.

## Group document types with a category

1. Open a document type and go to its **Settings**.
2. Fill in **Category (optional)**. Pick an existing category from the list or type a new one.
3. Save.

Once at least one type has a category, the list is split into sections, one per category, each with its count, for example **Accounting (4)**. Types without a category appear under **Uncategorized**. If no type has a category, the list stays a flat grid.

Click a section heading to collapse or expand it. DocProc remembers which sections you collapsed in this browser.

Category and tags are set on the settings page, not when you first create a type.

### How categories are matched

- Spelling is compared ignoring case: "accounting" and "Accounting" are the same category. If you type a spelling that already exists, DocProc uses the existing one.
- **Uncategorized** is reserved. Entering it (or leaving the field empty) means "no category".
- A category can be up to 60 characters.
- Changing only the capitalization of a type's category (for example "accounting" to "Accounting") updates it on **every** type in that category. Renaming a category to a different word means editing each type.

## Add tags

Use tags for things that cut across categories, such as `finance` or `quarterly`. In **Settings**, type in **Tags (optional)** and press Enter or comma. Pasting `a, b, c` adds three tags.

- Tags are lowercase and hyphenated: "Q1 Report" becomes `q1-report`. Duplicates are dropped.
- A type can have up to **20** tags, each up to **40** characters. The tag field refuses a 21st tag or one over 40 characters and says why, and the category field stops at 60 characters. Only the API and MCP return a `400` error for values over the limits.

## Find document types

- **Search** matches names and slugs. While a search or tag filter is active, collapsed sections open so you see every match.
- **Tags** opens a menu of all tags in use. Tick several to narrow the list: a type must have **all** the selected tags to show. Remove a tag with the x on its chip, or click a tag on any card to filter by it.
- **Sort** offers **Name** (the default), **Last updated** and **To review** (most documents waiting for review first).

Search, tag filters and sort are stored in the page URL. To share a filtered view or bookmark it, copy the address from the browser. Reloading keeps the view.

## Use the API

Updating a document type needs a signed-in session, not the API key. Pass your session cookie: `$SESSION_COOKIE` is the `better-auth.session_token=…` cookie your browser holds after signing in (named `__Secure-better-auth.session_token` when the server runs on HTTPS), copied from the browser's developer tools.

```bash
curl -X PUT "$DOCPROC_URL/api/document-types/invoice" \
  -H "Content-Type: application/json" \
  -H "Cookie: $SESSION_COOKIE" \
  -d '{ "category": "Accounting", "tags": ["finance", "ap"] }'
```

Every document type in API responses has `category` (a string or `null`) and `tags` (an array). Values are normalized as described above. An invalid value, such as too many tags, returns `400` with an `error` message.

**`tags` replaces the whole list.** Sending `["ap"]` leaves the type with only `ap`; to add one tag, send the existing tags plus the new one. Send `[]` to remove all tags. Send `"category": null` (or an empty string) to remove the category. Leave a field out to keep it as it is.

## Use MCP

If you have connected Claude over [MCP](../spec-target/11-mcp.md):

- `list_document_types` returns `category` and `tags` for each type and accepts two optional filters: `category` (case-insensitive; an empty string or "Uncategorized" matches types with no category) and `tag` (one tag, normalized before matching).
- `get_document_type` returns `category` and `tags`.
- `create_document_type` and `update_document_type` (admin) accept `category` and `tags`. As in the REST API, `tags` replaces the list and a null or empty `category` clears it.
