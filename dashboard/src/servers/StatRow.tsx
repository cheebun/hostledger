import { StatRow as ListStatRow } from '@/components/list/StatRow'
import { formatMoney } from '@/lib/money'
import { strings } from '@/strings'
import { serverStatsQuery } from './api'

const T = strings.servers.stats

/** Total · Active · Keep · Monthly · Yearly from `GET /api/servers/stats`; nothing while they load, an alert in their
 * place when they fail. */
export function StatRow() {
  return (
    <ListStatRow
      query={serverStatsQuery}
      strings={T}
      columns="grid-cols-2 md:grid-cols-3 lg:grid-cols-5"
      entries={(data, note) => [
        [T.total, String(data.total)],
        [T.active, String(data.active)],
        [T.keep, String(data.keep)],
        [T.monthly, formatMoney(data.monthly_cents, data.currency), note],
        [T.yearly, formatMoney(data.yearly_cents, data.currency), note],
      ]}
    />
  )
}
