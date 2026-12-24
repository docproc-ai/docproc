import { useCallback, useEffect, useMemo, useState } from 'react'
import { CategoryInput } from '@/components/category-input'
import Editor from '@/components/editor'
import { SchemaEditorTab } from '@/components/editor-tabs'
import { ModelSelector } from '@/components/model-selector'
import { type JsonSchema, SchemaBuilder } from '@/components/schema-builder'
import { TagInput } from '@/components/tag-input'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  type WebhookConfig,
  WebhookConfigComponent,
} from '@/components/webhook-config'
import { formFromSaved } from '@/lib/document-type-form'
import { allCategories, allTags } from '@/lib/document-type-grouping'
import { useDocumentTypes } from '@/lib/queries'

interface DocumentTypeFormProps {
  initialData?: {
    name: string
    validationInstructions: string | null
    modelName: string
    slugPattern: string | null
    schema: JsonSchema
    webhookConfig?: WebhookConfig | null
    category?: string | null
    tags?: string[]
  }
  /** Show the Category and Tags fields (settings page only). */
  showOrganization?: boolean
  onFormDataChange?: (formData: {
    name: string
    validationInstructions: string
    modelName: string
    slugPattern: string
    schema: JsonSchema
    webhookConfig: WebhookConfig | null
    category: string
    tags: string[]
    isValid: boolean
  }) => void
}

const defaultSchema: JsonSchema = {
  type: 'object',
  title: 'New Document',
  properties: {
    field_1: {
      type: 'string',
      title: 'Field 1',
      description: 'Description for field 1',
    },
  },
  required: ['field_1'],
}

export function DocumentTypeForm({
  initialData,
  onFormDataChange,
  showOrganization = false,
}: DocumentTypeFormProps) {
  const { data: existingTypes } = useDocumentTypes()
  const categorySuggestions = useMemo(
    () => allCategories(existingTypes ?? []),
    [existingTypes],
  )
  const tagSuggestions = useMemo(
    () => allTags(existingTypes ?? []),
    [existingTypes],
  )
  // Same helper the settings page uses to detect changes, so they can't drift
  const [initial] = useState(() =>
    formFromSaved(initialData ?? { name: '', schema: defaultSchema }),
  )
  const [name, setName] = useState(initial.name)
  const [validationInstructions, setValidationInstructions] = useState(
    initial.validationInstructions,
  )
  const [modelName, setModelName] = useState(initial.modelName)
  const [slugPattern, setSlugPattern] = useState(initial.slugPattern)
  const [schemaText, setSchemaText] = useState(
    JSON.stringify(initial.schema, null, 2),
  )
  const [webhookConfig, setWebhookConfig] = useState<WebhookConfig | null>(
    initial.webhookConfig,
  )
  const [category, setCategory] = useState(initial.category)
  const [tags, setTags] = useState<string[]>(initial.tags)

  // After a save the server may re-spell category/tags; follow the saved
  // values (only these two fields) so the form doesn't stay dirty.
  const savedCategory = initialData?.category
  const savedTagsKey = JSON.stringify(initialData?.tags)
  useEffect(() => {
    setCategory(savedCategory || '')
    setTags(initialData?.tags ?? [])
  }, [savedCategory, savedTagsKey])

  const isValid = !!name

  const schema: JsonSchema = useMemo(() => {
    try {
      return JSON.parse(schemaText)
    } catch (_e) {
      return { type: 'object', properties: {} }
    }
  }, [schemaText])

  // Notify parent component when form data changes
  useEffect(() => {
    if (onFormDataChange) {
      onFormDataChange({
        name,
        validationInstructions,
        modelName,
        slugPattern,
        schema,
        webhookConfig,
        category,
        tags,
        isValid,
      })
    }
  }, [
    name,
    validationInstructions,
    modelName,
    slugPattern,
    schema,
    webhookConfig,
    category,
    tags,
    isValid,
    onFormDataChange,
  ])

  const handleSchemaTextChange = useCallback((text: string | undefined) => {
    setSchemaText(text || '')
  }, [])

  const handleSchemaBuilderChange = useCallback((newSchema: JsonSchema) => {
    setSchemaText(JSON.stringify(newSchema, null, 2))
  }, [])

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <Card>
        <CardHeader>
          <CardTitle>General Information</CardTitle>
          <CardDescription>
            Give your document type a name and configure AI model.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="name">Name *</Label>
            <Input
              id="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Invoices"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="modelName">AI Model (optional)</Label>
            <ModelSelector
              value={modelName}
              onChange={setModelName}
              placeholder="Select a model or use default..."
            />
            <p className="text-xs text-muted-foreground">
              Leave blank to use the default model. You can also type a custom
              model ID.
            </p>
          </div>
          {showOrganization && (
            <>
              <div className="space-y-2">
                <Label htmlFor="category">Category (optional)</Label>
                <CategoryInput
                  id="category"
                  ownCategory={initialData?.category}
                  value={category}
                  onChange={setCategory}
                  suggestions={categorySuggestions}
                />
                <p className="text-xs text-muted-foreground">
                  Groups this type on the document types list. Pick an existing
                  category or type a new one.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="tags">Tags (optional)</Label>
                <TagInput
                  id="tags"
                  value={tags}
                  onChange={setTags}
                  suggestions={tagSuggestions}
                />
              </div>
            </>
          )}
          <div className="space-y-2">
            <Label htmlFor="slugPattern">
              Document Slug Pattern (optional)
            </Label>
            <Input
              id="slugPattern"
              value={slugPattern}
              onChange={(e) => setSlugPattern(e.target.value)}
              placeholder="e.g., {vendor}-{invoice_number}-{id()}"
              className="font-mono text-sm"
            />
            <p className="text-xs text-muted-foreground">
              Pattern for generating document slugs from extracted data. Use{' '}
              <code className="bg-muted px-1 rounded">{'{field_name}'}</code> to
              reference schema fields, or{' '}
              <code className="bg-muted px-1 rounded">{'{id()}'}</code> for a
              unique ID.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Validation Instructions</CardTitle>
          <CardDescription>
            Define validation criteria to verify documents match this type
            before processing. This helps avoid wasting tokens on incorrect
            document types.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            <Label htmlFor="validationInstructions">
              Instructions (optional)
            </Label>
            <p className="text-muted-foreground mb-2 text-sm">
              Describe what the document should contain. If validation fails,
              processing will be skipped.
            </p>
            <div className="h-75">
              <Editor
                language="markdown"
                value={validationInstructions}
                onChange={(text) => setValidationInstructions(text || '')}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Schema Definition</CardTitle>
          <CardDescription>
            Define the structure of the data you want to extract. Use the
            builder for a visual experience or edit the JSON directly.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="builder" className="flex h-full flex-col">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="builder">Builder</TabsTrigger>
              <TabsTrigger value="schema">JSON</TabsTrigger>
            </TabsList>
            <div className="flex-grow overflow-auto pt-4">
              <TabsContent value="builder">
                <SchemaBuilder
                  schema={schema}
                  onChange={handleSchemaBuilderChange}
                />
              </TabsContent>
              <TabsContent value="schema" className="h-full">
                <SchemaEditorTab
                  value={schemaText}
                  onChange={handleSchemaTextChange}
                />
              </TabsContent>
            </div>
          </Tabs>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Integrations</CardTitle>
          <CardDescription>
            Configure webhooks to notify external services when documents are
            processed.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <WebhookConfigComponent
            config={webhookConfig}
            onChange={setWebhookConfig}
          />
        </CardContent>
      </Card>
    </div>
  )
}
