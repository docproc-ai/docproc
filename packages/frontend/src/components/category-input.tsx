import {
  MAX_CATEGORY_LENGTH,
  normalizeCategory,
} from '@docproc/backend/src/lib/tags'
import { X } from 'lucide-react'
import { useState } from 'react'
import { Input } from '@/components/ui/input'

interface CategoryInputProps {
  id?: string
  value: string
  onChange: (value: string) => void
  suggestions: string[]
}

/**
 * Free-typed category with an existing-categories list. ui/combobox.tsx can't
 * commit an arbitrary typed value cleanly, so this is an Input plus a list.
 */
export function CategoryInput({
  id,
  value,
  onChange,
  suggestions,
}: CategoryInputProps) {
  const [focused, setFocused] = useState(false)

  const snap = (raw: string) => {
    const normalized = normalizeCategory(raw)
    if (normalized === null) return ''
    return (
      suggestions.find((s) => s.toLowerCase() === normalized.toLowerCase()) ??
      normalized
    )
  }

  const needle = value.trim().toLowerCase()
  const shown = suggestions.filter(
    (s) => s.toLowerCase().includes(needle) && s !== value,
  )

  return (
    <div className="relative">
      <Input
        id={id}
        value={value}
        maxLength={MAX_CATEGORY_LENGTH}
        placeholder="e.g., Finance"
        autoComplete="off"
        className="pr-8"
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          const snapped = snap(value)
          if (snapped !== value) onChange(snapped)
        }}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear category"
          className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2"
          onMouseDown={(e) => {
            e.preventDefault()
            onChange('')
          }}
        >
          <X className="size-4" />
        </button>
      )}
      {focused && shown.length > 0 && (
        <ul className="bg-popover text-popover-foreground ring-foreground/10 absolute z-50 mt-1 max-h-48 w-full overflow-y-auto rounded-md p-1 shadow-md ring-1">
          {shown.map((s) => (
            <li key={s}>
              <button
                type="button"
                className="hover:bg-accent hover:text-accent-foreground w-full rounded-sm px-2 py-1.5 text-left text-sm"
                onMouseDown={(e) => {
                  e.preventDefault()
                  onChange(s)
                  setFocused(false)
                }}
              >
                {s}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
