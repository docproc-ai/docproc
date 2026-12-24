import { Check, Square } from 'lucide-react'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

interface ProcessingBannerProps {
  startedAt: string
  canApprove: boolean
  onApproveAnyway: () => void
  onCancel: () => void
}

export function ProcessingBanner({
  startedAt,
  canApprove,
  onApproveAnyway,
  onCancel,
}: ProcessingBannerProps) {
  const time = new Date(startedAt).toLocaleTimeString()
  return (
    <Alert>
      <Spinner />
      <AlertDescription>
        Extraction in progress since {time}. Its result is saved only if you
        don't approve or cancel first.
      </AlertDescription>
      <AlertAction>
        <div className="flex gap-2">
          {canApprove && (
            <Button variant="outline" size="xs" onClick={onApproveAnyway}>
              <Check className="h-4 w-4" />
              Approve anyway
            </Button>
          )}
          <Button variant="outline" size="xs" onClick={onCancel}>
            <Square className="h-4 w-4" />
            Cancel extraction
          </Button>
        </div>
      </AlertAction>
    </Alert>
  )
}
