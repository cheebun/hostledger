import type { Stat } from '@/components/list/StatRow'
import { formatMoney } from '@/lib/money'
import { z } from '@/lib/zod'
import { strings } from '@/strings'

const int = z.number().int()

/** `GET /api/domains/stats` and `GET /api/misc/stats`: the servers stats without Keep. */
export const ServiceStats = z.object({
  total: int,
  active: int,
  monthly_cents: int,
  yearly_cents: int,
  currency: z.string(),
  not_converted: int,
})
export type ServiceStats = z.infer<typeof ServiceStats>

const T = strings.service.stats

/** Total · Active · Monthly · Yearly; `note` (the not-converted note) goes under the two sums. */
export function serviceStatEntries(data: ServiceStats, note: string | undefined): Stat[] {
  return [
    [T.total, String(data.total)],
    [T.active, String(data.active)],
    [T.monthly, formatMoney(data.monthly_cents, data.currency), note],
    [T.yearly, formatMoney(data.yearly_cents, data.currency), note],
  ]
}
