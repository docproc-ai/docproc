import { describe, expect, it } from 'vitest'
import {
  type DocumentTypeFormData,
  documentTypeFormChanged,
  formFromSaved,
  type SavedDocumentType,
} from './document-type-form'

const saved: SavedDocumentType = {
  name: 'Invoices',
  validationInstructions: null,
  modelName: null,
  slugPattern: null,
  schema: { type: 'object', properties: {} },
  webhookConfig: null,
  category: 'Finance',
  tags: ['a'],
}
const form: DocumentTypeFormData = formFromSaved(saved)

describe('documentTypeFormChanged', () => {
  it('detects a tag change', () =>
    expect(documentTypeFormChanged(saved, { ...form, tags: ['a', 'b'] })).toBe(
      true,
    ))
  it('is order-sensitive for tags', () =>
    expect(
      documentTypeFormChanged(
        { ...saved, tags: ['a', 'b'] },
        { ...form, tags: ['b', 'a'] },
      ),
    ).toBe(true))
  it('detects a category change', () =>
    expect(documentTypeFormChanged(saved, { ...form, category: 'HR' })).toBe(
      true,
    ))
  it('treats "" and null category as equal', () =>
    expect(
      documentTypeFormChanged(
        { ...saved, category: null },
        { ...form, category: '' },
      ),
    ).toBe(false))
  it('is false right after save when the form was rebuilt from the saved type', () =>
    expect(documentTypeFormChanged(saved, formFromSaved(saved))).toBe(false))
  it('detects changes in the existing fields', () => {
    expect(documentTypeFormChanged(saved, { ...form, name: 'X' })).toBe(true)
    expect(
      documentTypeFormChanged(saved, { ...form, validationInstructions: 'v' }),
    ).toBe(true)
    expect(documentTypeFormChanged(saved, { ...form, modelName: 'm' })).toBe(
      true,
    )
    expect(documentTypeFormChanged(saved, { ...form, slugPattern: 's' })).toBe(
      true,
    )
    expect(
      documentTypeFormChanged(saved, {
        ...form,
        schema: { type: 'object', properties: { a: { type: 'string' } } },
      }),
    ).toBe(true)
    expect(
      documentTypeFormChanged(saved, {
        ...form,
        webhookConfig: { url: 'x' } as never,
      }),
    ).toBe(true)
  })
})
