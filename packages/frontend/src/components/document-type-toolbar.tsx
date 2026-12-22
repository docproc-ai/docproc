import { ChevronDown, Tags, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { TypeListSearch, TypeSort } from '@/lib/document-type-grouping'

export function DocumentTypeToolbar({
  search,
  availableTags,
  onChange,
}: {
  search: TypeListSearch
  availableTags: string[]
  onChange: (next: Partial<TypeListSearch>) => void
}) {
  // Local input state: the URL commits asynchronously, so a controlled input
  // bound to it would reset mid-typing. Debounce writes; re-sync on external change.
  const [input, setInput] = useState(search.q)
  const lastSent = useRef(search.q)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    if (search.q !== lastSent.current) {
      lastSent.current = search.q
      clearTimeout(timer.current)
      setInput(search.q)
    }
  }, [search.q])

  useEffect(() => () => clearTimeout(timer.current), [])

  const handleInput = (value: string) => {
    setInput(value)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      lastSent.current = value
      onChangeRef.current({ q: value })
    }, 300)
  }

  const toggleTag = (tag: string, on: boolean) =>
    onChange({
      tags: on ? [...search.tags, tag] : search.tags.filter((t) => t !== tag),
    })

  return (
    <div className="mb-6 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          placeholder="Search document types..."
          value={input}
          onChange={(e) => handleInput(e.target.value)}
          className="max-w-sm"
        />
        {availableTags.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline">
                <Tags className="size-4" />
                Tags
                <ChevronDown className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-h-72 overflow-y-auto"
            >
              <DropdownMenuLabel>Filter by tag</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {availableTags.map((tag) => (
                <DropdownMenuCheckboxItem
                  key={tag}
                  checked={search.tags.includes(tag)}
                  onCheckedChange={(on) => toggleTag(tag, on === true)}
                  onSelect={(e) => e.preventDefault()}
                >
                  {tag}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Select
          value={search.sort}
          onValueChange={(v) => onChange({ sort: v as TypeSort })}
        >
          <SelectTrigger className="w-44" aria-label="Sort">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="name">Name</SelectItem>
            <SelectItem value="updated">Last updated</SelectItem>
            <SelectItem value="review">To review</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {search.tags.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {search.tags.map((tag) => (
            <Badge key={tag} variant="secondary" className="gap-1">
              {tag}
              <button
                type="button"
                aria-label={`Remove tag ${tag}`}
                onClick={() => toggleTag(tag, false)}
                className="rounded-full hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  )
}
