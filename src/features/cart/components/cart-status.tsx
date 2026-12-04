import { AlertCircle, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui'

export function CartLoading() {
  return (
    <div role="status" className="flex flex-col items-center gap-4 py-14 text-center">
      <Loader2 aria-hidden="true" className="size-8 animate-spin text-text-muted" />
      <p className="text-[15px] text-text-muted">Loading your cart</p>
    </div>
  )
}

export function CartError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="mb-6 flex flex-col items-start gap-3 rounded-2xl border border-border-drawer bg-surface-drawer-panel p-4"
    >
      <p className="flex items-start gap-2 text-[14px] text-red-700">
        <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        {message}
      </p>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        Retry
      </Button>
    </div>
  )
}
