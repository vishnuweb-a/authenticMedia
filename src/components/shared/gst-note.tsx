import { GST } from '@/lib/gst'
import { cn } from '@/lib/cn'

/** Sits under a published price. A span, so it is valid inside a button. */
export function GstNote({ className }: { className?: string }) {
  return (
    GST && (
      <span className={cn('block text-[12px] font-medium text-text-muted', className)}>
        Inclusive of {GST.ratePercent}% GST
      </span>
    )
  )
}
