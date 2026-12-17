import { cn } from '@/lib/utils'
import { discountText, type Discount } from '@/lib/money'

/** Percent off and the savings in the display currency; a price increase is shown in the warning colour. */
export function DiscountBadge({ discount, currency }: { discount: Discount; currency: string }) {
  const { label, savings } = discountText(discount, currency)
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span
        className={cn(
          'rounded-sm px-1.5 py-0.5 font-medium text-sm',
          discount.off_percent >= 0 ? 'bg-success/12 text-success-foreground' : 'bg-warning/12 text-warning-foreground',
        )}
      >
        {label}
      </span>
      <span className="text-muted-foreground text-sm">{savings}</span>
    </span>
  )
}
