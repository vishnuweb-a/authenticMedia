import { Trash2 } from 'lucide-react'

import { ServiceIcon, isServiceIconName } from '@/components/shared'
import { formatInr } from '@/lib/format'
import type { CartLineItemProps } from '../types/cart.types'

/**
 * One cart line: icon tile, title, unit price × 1, line total, red delete.
 *
 * Geometry is measured from cart(screenshot).png at @3x and divided by 3:
 * card at least 87px tall with 20px inset, a 47px icon tile, content starting 106px from
 * the drawer edge, and a 32px delete button. There is deliberately **no
 * quantity stepper** — services are single-purchase and delete is the only line
 * action (verified absence, SCREEN-MAP.md → Cart).
 */
export function CartLineItem({ item, onRemove }: CartLineItemProps) {
  return (
    <li className="flex min-h-[87px] items-center py-3 gap-4 rounded-2xl border border-border-drawer bg-surface-drawer-item px-4">
      {isServiceIconName(item.icon) && (
        <ServiceIcon
          name={item.icon}
          tile
          className="size-12 shrink-0 rounded-[15px] border-0 bg-surface-drawer-tile"
        />
      )}

      {/* min-w-0 lets a long service name truncate instead of widening the row. */}
      <div className="min-w-0 flex-1">
        <p className="text-[15px] leading-tight font-bold text-text">{item.title}</p>
        {/* Services are single-purchase, so the line total is the price. */}
        <p className="mt-1.5 flex flex-wrap justify-between gap-x-2 text-[13px] leading-tight text-text-muted">
          <span>{formatInr(item.price)} × 1</span>
          <span className="text-[15px] font-semibold text-primary-mid">
            <span className="sr-only">Line total </span>
            {formatInr(item.price)}
          </span>
        </p>
      </div>

      <button
        type="button"
        onClick={() => onRemove(item.serviceId)}
        aria-label={`Remove ${item.title} from cart`}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-xl bg-red-500/10 text-red-600 transition-colors hover:bg-red-500/20"
      >
        <Trash2 aria-hidden="true" className="size-4" />
      </button>
    </li>
  )
}
