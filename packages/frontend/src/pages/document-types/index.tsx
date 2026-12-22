import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  File,
  FileCheck,
  FileJson,
  FileText,
  FileX,
  FolderPlus,
  Pencil,
  Plus,
} from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { DocumentTypeToolbar } from '@/components/document-type-toolbar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { authClient, useSession } from '@/lib/auth'
import {
  allTags,
  collapseKey,
  groupDocumentTypes,
  parseTypeListSearch,
  type TypeListSearch,
} from '@/lib/document-type-grouping'
import { PermissionError, useDocumentTypes } from '@/lib/queries'

// Document type card with distinctive styling
const MAX_CARD_TAGS = 3

function readCollapsed(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function writeCollapsed(key: string, collapsed: boolean) {
  try {
    if (collapsed) localStorage.setItem(key, '1')
    else localStorage.removeItem(key)
  } catch {
    // storage unavailable; collapse state just won't persist
  }
}

function DocumentTypeCard({
  docType,
  canEdit,
  canProcess,
  onTagClick,
}: {
  docType: {
    id: string
    name: string
    slug: string
    tags: string[]
    statusCounts: {
      pending: number
      processed: number
      approved: number
      rejected: number
    }
  }
  canEdit: boolean
  canProcess: boolean
  onTagClick: (tag: string) => void
}) {
  // Generate a subtle accent color based on the slug
  const hue =
    docType.slug.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0) %
    360

  return (
    <Card className="group gap-4 py-4 hover:border-primary/30 transition-colors">
      <CardHeader className="flex flex-row items-center gap-3 py-0 h-12">
        <div
          className="size-10 rounded-lg flex items-center justify-center shrink-0"
          style={{ background: `oklch(0.95 0.03 ${hue})` }}
        >
          <FileText
            className="size-5"
            strokeWidth={1.5}
            style={{ color: `oklch(0.5 0.15 ${hue})` }}
          />
        </div>
        <CardTitle className="text-lg line-clamp-2">{docType.name}</CardTitle>
      </CardHeader>

      {docType.tags.length > 0 && (
        <div className="flex flex-wrap gap-1 px-6">
          {docType.tags.slice(0, MAX_CARD_TAGS).map((tag) => (
            <Badge
              key={tag}
              variant="secondary"
              asChild
              className="cursor-pointer text-xs"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onTagClick(tag)
                }}
              >
                {tag}
              </button>
            </Badge>
          ))}
          {docType.tags.length > MAX_CARD_TAGS && (
            <Badge
              variant="outline"
              className="text-xs"
              title={docType.tags.slice(MAX_CARD_TAGS).join(', ')}
            >
              +{docType.tags.length - MAX_CARD_TAGS}
            </Badge>
          )}
        </div>
      )}

      <CardContent className="mt-auto flex items-center justify-between py-0">
        <div
          className="flex items-center gap-1 text-muted-foreground"
          title="Pending"
        >
          <File className="size-4" />
          <span className="text-sm">
            {docType.statusCounts.pending.toLocaleString()}
          </span>
        </div>
        <div
          className="flex items-center gap-1 text-info"
          title="Ready for review"
        >
          <FileJson className="size-4" />
          <span className="text-sm">
            {docType.statusCounts.processed.toLocaleString()}
          </span>
        </div>
        <div className="flex items-center gap-1 text-success" title="Approved">
          <FileCheck className="size-4" />
          <span className="text-sm">
            {docType.statusCounts.approved.toLocaleString()}
          </span>
        </div>
        <div
          className="flex items-center gap-1 text-destructive"
          title="Rejected"
        >
          <FileX className="size-4" />
          <span className="text-sm">
            {docType.statusCounts.rejected.toLocaleString()}
          </span>
        </div>
      </CardContent>

      <CardFooter className="justify-end border-t gap-2">
        {canEdit && (
          <Button variant="ghost" size="sm" asChild>
            <Link
              to="/document-types/$slug/settings"
              params={{ slug: docType.slug }}
            >
              <Pencil className="size-3.5" />
              Edit
            </Link>
          </Button>
        )}
        {canProcess && (
          <Button size="sm" asChild>
            <Link
              to="/document-types/$slug/process"
              params={{ slug: docType.slug }}
              search={{ q: '', status: 'all', page: 1 }}
            >
              Process
              <ArrowRight className="size-3.5" />
            </Link>
          </Button>
        )}
      </CardFooter>
    </Card>
  )
}

// Empty state with illustration
function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center py-20">
      <div className="w-24 h-24 mb-6 flex items-center justify-center">
        <FolderPlus className="size-16 text-muted-foreground" />
      </div>
      <h3 className="font-sans text-xl font-semibold mb-2">
        No document types yet
      </h3>
      <p className="text-muted-foreground text-center max-w-sm mb-6">
        Create your first document type to start extracting structured data from
        your documents.
      </p>
      <Button asChild>
        <Link to="/document-types/new">Create Document Type</Link>
      </Button>
    </div>
  )
}

// Loading skeleton
function LoadingSkeleton() {
  return (
    <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
      {[1, 2, 3].map((i) => (
        <div key={i} className="animate-pulse">
          <div className="bg-muted rounded-xl h-[160px]" />
        </div>
      ))}
    </div>
  )
}

export default function DocumentTypesPage() {
  const rawSearch = useSearch({ from: '/document-types' })
  const search = useMemo(() => parseTypeListSearch(rawSearch), [rawSearch])
  const navigate = useNavigate()
  const [collapsedTick, setCollapsedTick] = useState(0)
  const { data: documentTypes, isLoading, error } = useDocumentTypes()
  const { data: session } = useSession()
  const userRole =
    (session?.user as { role?: string } | undefined)?.role || 'none'

  const canCreateDocumentTypes = authClient.admin.checkRolePermission({
    permissions: { documentType: ['create'] },
    role: userRole as 'admin' | 'user' | 'none',
  })

  const canUpdateDocumentTypes = authClient.admin.checkRolePermission({
    permissions: { documentType: ['update'] },
    role: userRole as 'admin' | 'user' | 'none',
  })

  const canListDocuments = authClient.admin.checkRolePermission({
    permissions: { document: ['list'] },
    role: userRole as 'admin' | 'user' | 'none',
  })

  const updateSearch = useCallback(
    (next: Partial<TypeListSearch>) => {
      const merged = { ...search, ...next }
      navigate({
        to: '/document-types',
        search: {
          ...(merged.q ? { q: merged.q } : {}),
          ...(merged.tags.length ? { tags: merged.tags.join(',') } : {}),
          ...(merged.sort !== 'name' ? { sort: merged.sort } : {}),
        } as never,
        replace: true,
      })
    },
    [search, navigate],
  )

  const result = useMemo(
    () => (documentTypes ? groupDocumentTypes(documentTypes, search) : null),
    [documentTypes, search],
  )
  const availableTags = useMemo(
    () => (documentTypes ? allTags(documentTypes) : []),
    [documentTypes],
  )
  const filtering = search.q.trim() !== '' || search.tags.length > 0

  const addTag = (tag: string) => {
    if (!search.tags.includes(tag))
      updateSearch({ tags: [...search.tags, tag] })
  }

  const renderGrid = (items: NonNullable<typeof documentTypes>) => (
    <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {items.map((docType) => (
        <DocumentTypeCard
          key={docType.id}
          docType={docType}
          canEdit={canUpdateDocumentTypes}
          canProcess={canListDocuments}
          onTagClick={addTag}
        />
      ))}
    </div>
  )

  return (
    <div className="container mx-auto px-6 py-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-sans font-semibold tracking-tight">
            Document Types
          </h1>
        </div>
        {canCreateDocumentTypes && (
          <Button asChild className="self-start">
            <Link to="/document-types/new" className="gap-2">
              <Plus className="size-4" />
              New Document Type
            </Link>
          </Button>
        )}
      </div>

      {/* Toolbar */}
      {documentTypes && documentTypes.length > 0 && (
        <DocumentTypeToolbar
          search={search}
          availableTags={availableTags}
          onChange={updateSearch}
        />
      )}

      {/* Content */}
      {isLoading ? (
        <LoadingSkeleton />
      ) : error instanceof PermissionError ? (
        <div className="flex flex-col items-center justify-center py-20">
          <div className="w-24 h-24 mb-6 flex items-center justify-center rounded-full bg-muted">
            <FileText className="size-12 text-muted-foreground" />
          </div>
          <h3 className="font-sans text-xl font-semibold mb-2">No Access</h3>
          <p className="text-muted-foreground text-center max-w-sm">
            You don't have permission to view document types. Contact an
            administrator to request access.
          </p>
        </div>
      ) : error ? (
        <div className="bg-destructive/10 text-destructive rounded-lg p-6">
          <h3 className="font-medium mb-1">Failed to load document types</h3>
          <p className="text-sm opacity-80">Please try refreshing the page.</p>
        </div>
      ) : documentTypes && documentTypes.length === 0 ? (
        <EmptyState />
      ) : result && result.groups.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20">
          <div className="w-24 h-24 mb-6 flex items-center justify-center">
            <FileText className="size-16 text-muted-foreground" />
          </div>
          <h3 className="font-sans text-xl font-semibold mb-2">
            No document types match these filters
          </h3>
          <Button
            variant="outline"
            className="mt-4"
            onClick={() => updateSearch({ q: '', tags: [] })}
          >
            Clear filters
          </Button>
        </div>
      ) : result && !result.grouped ? (
        renderGrid(result.groups[0].items)
      ) : (
        <div className="space-y-8" data-tick={collapsedTick}>
          {result?.groups.map((group) => {
            const key = collapseKey(group.key)
            const collapsed = !filtering && readCollapsed(key)
            const Chevron = collapsed ? ChevronRight : ChevronDown
            return (
              <section key={group.key}>
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  onClick={() => {
                    if (filtering) return
                    writeCollapsed(key, !collapsed)
                    setCollapsedTick((n) => n + 1)
                  }}
                  className="mb-4 flex items-center gap-2 text-lg font-semibold"
                >
                  <Chevron className="size-4" />
                  {group.label} ({group.items.length})
                </button>
                {!collapsed && renderGrid(group.items)}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
