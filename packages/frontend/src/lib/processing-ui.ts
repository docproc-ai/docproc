// Pure helpers for the "extraction in progress" UI on the review screen.

export function showProcessingBanner(doc: {
  processingActive?: boolean | null
  status?: string | null
}): boolean {
  return !!doc.processingActive && doc.status !== 'approved'
}

// Approving mid-extraction only makes sense when there is saved data to approve.
export function canApproveAnyway(doc: { extractedData?: unknown }): boolean {
  const data = doc.extractedData
  return (
    typeof data === 'object' && data !== null && Object.keys(data).length > 0
  )
}
