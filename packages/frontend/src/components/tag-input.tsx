import {
  MAX_TAG_LENGTH,
  MAX_TAGS,
  normalizeTag,
} from '@docproc/backend/src/lib/tags'
import { X } from 'lucide-react'
import { useId, useState } from 'react'
import { cn } from '@/lib/utils'

interface TagInputProps {
  value: string[]
  onChange: (tags: string[]) => void
  suggestions: string[]
  placeholder?: string
}

export function TagInput({
  value,
  onChange,
  suggestions,
  placeholder = 'Add a tag…',
}: TagInputProps) {
  const [text, setText] = useState('')
  const [focused, setFocused] = useState(false)
  const helpId = useId()

  const preview = normalizeTag(text)
  const atLimit = value.length >= MAX_TAGS
  const tooLong = preview.length > MAX_TAG_LENGTH
  const duplicate = preview !== '' && value.includes(preview)

  const help = atLimit
    ? `At most ${MAX_TAGS} tags.`
    : tooLong
      ? `Tags can be at most ${MAX_TAG_LENGTH} characters.`
      : duplicate
        ? `"${preview}" is already added.`
        : preview && preview !== text.trim()
          ? `Will be added as "${preview}".`
          : 'Press Enter or comma to add. Tags are lower-case, with dashes between words.'

  const add = (raw: string) => {
    const tag = normalizeTag(raw)
    if (!tag || tag.length > MAX_TAG_LENGTH || value.length >= MAX_TAGS) return
    if (!value.includes(tag)) onChange([...value, tag])
    setText('')
  }

  const remove = (tag: string) => onChange(value.filter((t) => t !== tag))

  const shown = suggestions
    .filter((s) => !value.includes(s) && s.includes(preview))
    .slice(0, 8)

  return (
    <div className="relative space-y-1">
      <div
        className={cn(
          'dark:bg-input/30 border-input focus-within:border-ring focus-within:ring-ring/50 flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border bg-transparent px-2 py-1.5 text-sm shadow-xs focus-within:ring-[3px]',
        )}
      >
        {value.map((tag) => (
          <span
            key={tag}
            className="bg-muted text-foreground flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-medium"
          >
            {tag}
            <button
              type="button"
              aria-label={`Remove tag ${tag}`}
              className="opacity-50 hover:opacity-100"
              onClick={() => remove(tag)}
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
        <input
          value={text}
          disabled={atLimit}
          placeholder={value.length === 0 ? placeholder : undefined}
          aria-describedby={helpId}
          className="min-w-24 flex-1 bg-transparent outline-none disabled:cursor-not-allowed"
          onChange={(e) => {
            const v = e.target.value
            if (v.includes(',')) {
              const parts = v.split(',')
              for (const p of parts.slice(0, -1)) add(p)
              setText(parts[parts.length - 1])
            } else {
              setText(v)
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add(text)
            } else if (e.key === 'Backspace' && text === '' && value.length) {
              remove(value[value.length - 1])
            }
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false)
            add(text)
          }}
        />
      </div>
      {focused && shown.length > 0 && !atLimit && (
        <ul className="bg-popover text-popover-foreground ring-foreground/10 absolute z-50 mt-1 max-h-48 w-full overflow-y-auto rounded-md p-1 shadow-md ring-1">
          {shown.map((s) => (
            <li key={s}>
              <button
                type="button"
                className="hover:bg-accent hover:text-accent-foreground w-full rounded-sm px-2 py-1.5 text-left text-sm"
                // mousedown fires before the input's blur, so the pick isn't lost
                onMouseDown={(e) => {
                  e.preventDefault()
                  add(s)
                }}
              >
                {s}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p
        id={helpId}
        className={cn(
          'text-xs',
          atLimit || tooLong || duplicate
            ? 'text-destructive'
            : 'text-muted-foreground',
        )}
      >
        {help}
      </p>
    </div>
  )
}
