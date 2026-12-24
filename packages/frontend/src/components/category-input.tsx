import {
  MAX_CATEGORY_LENGTH,
  normalizeCategory,
} from '@docproc/backend/src/lib/tags'
import { X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

interface CategoryInputProps {
  id?: string
  value: string
  onChange: (value: string) => void
  suggestions: string[]
  /** The type's own saved category. Never snapped to, so a re-case stays possible. */
  ownCategory?: string | null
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
  ownCategory,
}: CategoryInputProps) {
  const [focused, setFocused] = useState(false)
  const [open, setOpen] = useState(true)
  const [active, setActive] = useState(-1)
  const listId = useId()

  const snap = (raw: string) => {
    const normalized = normalizeCategory(raw)
    if (normalized === null) return ''
    const lower = normalized.toLowerCase()
    if (ownCategory && ownCategory.toLowerCase() === lower) return normalized
    return suggestions.find((s) => s.toLowerCase() === lower) ?? normalized
  }

  const needle = value.trim().toLowerCase()
  const shown = suggestions.filter(
    (s) => s.toLowerCase().includes(needle) && s !== value,
  )
  const listVisible = focused && open && shown.length > 0

  useEffect(() => {
    setActive((a) => (a >= shown.length ? -1 : a))
  }, [shown.length])

  const recase =
    !!ownCategory &&
    value.trim() !== '' &&
    value.trim() !== ownCategory &&
    value.trim().toLowerCase() === ownCategory.toLowerCase()

  const pick = (s: string) => {
    onChange(s)
    setOpen(false)
    setActive(-1)
  }

  return (
    <div className="relative">
      <Input
        id={id}
        value={value}
        maxLength={MAX_CATEGORY_LENGTH}
        placeholder="e.g., Finance"
        autoComplete="off"
        className="pr-8"
        role="combobox"
        aria-expanded={listVisible}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={
          listVisible && active >= 0 ? `${listId}-${active}` : undefined
        }
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
          setActive(-1)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && shown.length) {
            e.preventDefault()
            setOpen(true)
            setActive((a) => (a + 1) % shown.length)
          } else if (e.key === 'ArrowUp' && shown.length) {
            e.preventDefault()
            setOpen(true)
            setActive((a) => (a <= 0 ? shown.length - 1 : a - 1))
          } else if (e.key === 'Escape' && listVisible) {
            e.preventDefault()
            setOpen(false)
            setActive(-1)
          } else if (e.key === 'Enter' && listVisible) {
            const s = shown[active]
            if (s) {
              e.preventDefault()
              pick(s)
            }
          }
        }}
        onFocus={() => {
          setFocused(true)
          setOpen(true)
        }}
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
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onChange('')}
        >
          <X className="size-4" />
        </button>
      )}
      {recase && (
        <p className="text-muted-foreground mt-1 text-xs">
          Changes the capitalization for every type in this category.
        </p>
      )}
      {listVisible && (
        <ul
          id={listId}
          role="listbox"
          className="bg-popover text-popover-foreground ring-foreground/10 absolute z-50 mt-1 max-h-48 w-full overflow-y-auto rounded-md p-1 shadow-md ring-1"
        >
          {shown.map((s, i) => (
            <li
              key={s}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              tabIndex={-1}
              className={cn(
                'w-full cursor-default rounded-sm px-2 py-1.5 text-left text-sm',
                i === active
                  ? 'bg-accent text-accent-foreground'
                  : 'hover:bg-accent hover:text-accent-foreground',
              )}
              onMouseDown={(e) => {
                e.preventDefault()
                pick(s)
              }}
            >
              {s}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
