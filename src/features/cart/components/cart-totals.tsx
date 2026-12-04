import { Button } from '@/components/ui'
import { formatInr } from '@/lib/format'
import { GST, splitInclusiveGst } from '@/lib/gst'
import type { CartItem } from '@/types'

const paise = (amount: number) =>
  `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function TotalRow({ total }: { total: number }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <p className="text-[21px] font-bold text-text">Total payable</p>
      <p className="text-[21px] font-bold text-text">{formatInr(total)}</p>
    </div>
  )
}

/** The drawer floor for a step that only moves on: Total, then one button. */
export function StepFooter({
  total,
  label,
  note,
  onNext,
}: {
  total: number
  label: string
  /** Something the shopper should know before moving on. */
  note?: string | undefined
  onNext: () => void
}) {
  return (
    <div className="border-t border-border-drawer bg-surface-drawer-footer px-[25px] pt-[22px] pb-6">
      <TotalRow total={total} />
      {note && <p className="mt-2 text-[13px] text-text-muted">{note}</p>}
      <Button size="sm" onClick={onNext} className="mt-[22px] h-11 w-full text-[15px]">
        {label}
      </Button>
    </div>
  )
}

/** How the total is made up. `items` lists the lines where they are not already on screen. */
export function PriceSummary({
  total,
  itemCount,
  items,
}: {
  total: number
  itemCount: number
  items?: readonly CartItem[]
}) {
  const split = GST && splitInclusiveGst(total, GST.ratePercent)
  const rows: [string, string][] = [
    ...(items ?? []).map((item): [string, string] => [`${item.title} × 1`, formatInr(item.price)]),
    [`Subtotal (${itemCount} ${itemCount === 1 ? 'service' : 'services'})`, formatInr(total)],
    ...(GST && split
      ? ([
          ['Taxable value', paise(split.taxable)],
          [`GST ${GST.ratePercent}% (included)`, paise(split.gst)],
        ] as [string, string][])
      : []),
  ]

  return (
    <section
      aria-labelledby="price-summary-title"
      className="rounded-2xl border border-border-drawer bg-surface-drawer-panel p-5"
    >
      <h3 id="price-summary-title" className="text-[17px] font-bold text-text">
        {items ? 'Order summary' : 'Price details'}
      </h3>
      <dl className="mt-3 flex flex-col gap-2 text-[14px]">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="min-w-0 text-text-muted">{label}</dt>
            <dd className="shrink-0 text-text">{value}</dd>
          </div>
        ))}
      </dl>
      {GST && <p className="mt-3 text-[13px] text-text-subtle">Prices include GST.</p>}
    </section>
  )
}
