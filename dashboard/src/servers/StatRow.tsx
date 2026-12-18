import { useQuery } from '@tanstack/react-query'
import { CircleAlertIcon } from 'lucide-react'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { formatMoney } from '@/lib/money'
import { strings } from '@/strings'
import { serverStatsQuery } from './api'

const T = strings.servers.stats

/** Total · Active · Keep · Monthly · Yearly from `GET /api/servers/stats`; nothing while they load, an alert in their
 * place when they fail. */
export function StatRow() {
  const { data, isError } = useQuery(serverStatsQuery)
  if (!data) {
    if (!isError) return null
    return (
      <section aria-label={T.label}>
        <Alert variant="error">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{T.loadFailed}</AlertTitle>
        </Alert>
      </section>
    )
  }
  const note = data.not_converted > 0 ? T.notConverted(data.not_converted) : undefined
  const stats: [label: string, value: string, note?: string][] = [
    [T.total, String(data.total)],
    [T.active, String(data.active)],
    [T.keep, String(data.keep)],
    [T.monthly, formatMoney(data.monthly_cents, data.currency), note],
    [T.yearly, formatMoney(data.yearly_cents, data.currency), note],
  ]
  return (
    <section aria-label={T.label}>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
        {stats.map(([label, value, note]) => (
          <div key={label} className="flex min-w-0 flex-col gap-1 rounded-xl border p-4">
            <dt className="text-muted-foreground text-sm">{label}</dt>
            <dd className="wrap-anywhere font-semibold text-xl tabular-nums">{value}</dd>
            {note && <dd className="text-muted-foreground text-xs">{note}</dd>}
          </div>
        ))}
      </dl>
    </section>
  )
}
