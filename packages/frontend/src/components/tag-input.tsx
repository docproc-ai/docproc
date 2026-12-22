import {
  MAX_TAG_LENGTH,
  MAX_TAGS,
  normalizeTag,
} from '@docproc/backend/src/lib/tags'
import { X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { mergeTags } from '@/lib/merge-tags'
import { cn } from '@/lib/utils'

interface TagInputProps {
  value: string[]
  onChange: (tags: string[]) => void
  suggestions: string[]
  placeholder?: string
  /** id for the inner text input, so a <Label htmlFor> can point at it */
  id?: string
}

export function TagInput({
  value,
  onChange,
  suggestions,
  placeholder = 'Add a tag…',
  id,
}: TagInputProps) {
  const [text, setText] = useState('')
  const [focused, setFocused] = useState(false)
  const [open, setOpen] = useState(true)
  const [active, setActive] = useState(-1)
  const [notice, setNotice] = useState<string | null>(null)
  const helpId = useId()
  const listId = useId()

  const preview = normalizeTag(text)
  const atLimit = value.length >= MAX_TAGS
  const tooLong = preview.length > MAX_TAG_LENGTH
  const duplicate = preview !== '' && value.includes(preview)

  const help =
    notice ??
    (atLimit
      ? `At most ${MAX_TAGS} tags.`
      : tooLong
        ? `Tags can be at most ${MAX_TAG_LENGTH} characters.`
        : duplicate
          ? `"${preview}" is already added.`
          : preview && preview !== text.trim()
            ? `Will be added as "${preview}".`
            : 'Press Enter or comma to add. Tags are lower-case, with dashes between words.')
  const isError = !!notice || atLimit || tooLong || duplicate

  /** Merges entries in one onChange; returns whether the input text can be cleared. */
  const add = (raw: string[]): boolean => {
    const { tags, error } = mergeTags(value, raw)
    if (tags.length !== value.length) onChange(tags)
    setNotice(error)
    return error === null
  }

  const remove = (tag: string) => onChange(value.filter((t) => t !== tag))

  const shown = suggestions
    .filter((s) => !value.includes(s) && s.includes(preview))
    .slice(0, 8)
  const listVisible = focused && open && shown.length > 0 && !atLimit

  useEffect(() => {
    setActive((a) => (a >= shown.length ? -1 : a))
  }, [shown.length])

  const pick = (s: string) => {
    add([s])
    setText('')
    setActive(-1)
  }

  return (
    <div className="relative space-y-1">
      <div className="dark:bg-input/30 border-input focus-within:border-ring focus-within:ring-ring/50 flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border bg-transparent px-2 py-1.5 text-sm shadow-xs focus-within:ring-[3px]">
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
          id={id}
          value={text}
          placeholder={value.length === 0 ? placeholder : undefined}
          aria-describedby={helpId}
          role="combobox"
          aria-expanded={listVisible}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            listVisible && active >= 0 ? `${listId}-${active}` : undefined
          }
          className="min-w-24 flex-1 bg-transparent outline-none"
          onChange={(e) => {
            const v = e.target.value
            setOpen(true)
            setActive(-1)
            setNotice(null)
            if (v.includes(',')) {
              const parts = v.split(',')
              add(parts.slice(0, -1))
              setText(parts[parts.length - 1])
            } else {
              setText(v)
            }
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text')
            if (!pasted.includes(',')) return
            e.preventDefault()
            const el = e.currentTarget
            const merged =
              text.slice(0, el.selectionStart ?? text.length) +
              pasted +
              text.slice(el.selectionEnd ?? text.length)
            setOpen(true)
            setActive(-1)
            if (add(merged.split(','))) setText('')
            else setText(merged)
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
            } else if (e.key === 'Enter') {
              e.preventDefault()
              const s = listVisible ? shown[active] : undefined
              if (s) pick(s)
              else if (add([text])) setText('')
            } else if (e.key === 'Backspace' && text === '' && value.length) {
              remove(value[value.length - 1])
            }
          }}
          onFocus={() => {
            setFocused(true)
            setOpen(true)
          }}
          onBlur={() => {
            setFocused(false)
            if (add([text])) setText('')
          }}
        />
      </div>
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
              // mousedown fires before the input's blur, so the pick isn't lost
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
      <p
        id={helpId}
        className={cn(
          'text-xs',
          isError ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        {help}
      </p>
    </div>
  )
}
