import { describe, expect, it } from 'vitest'
import { canApproveAnyway, showProcessingBanner } from './processing-ui'

describe('showProcessingBanner', () => {
  it('shows while an extraction is active', () => {
    expect(
      showProcessingBanner({ processingActive: true, status: 'processed' }),
    ).toBe(true)
  })
  it('banner hidden for approved', () => {
    expect(
      showProcessingBanner({ processingActive: true, status: 'approved' }),
    ).toBe(false)
  })
  it('banner hidden when processingActive is false', () => {
    expect(
      showProcessingBanner({ processingActive: false, status: 'pending' }),
    ).toBe(false)
  })
})

describe('canApproveAnyway', () => {
  it('approve-anyway hidden when extractedData is null or {}', () => {
    expect(canApproveAnyway({ extractedData: null })).toBe(false)
    expect(canApproveAnyway({ extractedData: undefined })).toBe(false)
    expect(canApproveAnyway({ extractedData: {} })).toBe(false)
  })
  it('allowed when there is saved data', () => {
    expect(canApproveAnyway({ extractedData: { a: 1 } })).toBe(true)
  })
})
