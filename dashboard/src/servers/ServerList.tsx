import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { DenseList } from '@/components/list/DenseList'
import { priceText } from '@/components/service/price'
import { discountText, formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import { strings } from '@/strings'
import { portText, sizeText } from './format'
import { COLUMNS, isSortable, shortHostname, type ColumnId, type SortableColumnId, type SortDir } from './list'
import { useListPrefs } from './listPrefs'
import type { Server } from './schemas'

const S = strings.servers

/** Inactive, Promo, Flash and Keep as badges, in that order; nothing when none is set. `inline` keeps them to one
 * line (table cells): badges that don't fit wrap onto lines the list's one-badge height hides, and a lone badge wider
 * than the cell ends in an ellipsis; all of them stay in the DOM text. */
export function ServerFlags({ server, inline = false }: { server: Server; inline?: boolean }) {
  const flags = [
    [!server.active, S.inactive],
    [server.promo, S.promo],
    [server.flash, S.flash],
    [server.keep, S.keep],
  ] as const
  const set = flags.filter(([on]) => on).map(([, label]) => label)
  if (set.length === 0) return null
  return (
    // h-5.5 is one badge: text-xs line (16 px) + py-0.5 + border.
    <ul aria-label={S.flags} className={cn('flex flex-wrap gap-x-1.5', inline ? 'h-5.5 overflow-hidden' : 'gap-y-1.5')}>
      {set.map((label) => (
        <li key={label} className={cn('rounded-sm border px-1.5 py-0.5 font-medium text-foreground text-xs', inline && 'min-w-0 truncate')}>
          {label}
        </li>
      ))}
    </ul>
  )
}

/** The hostname as the list shows it: up to its first dot while short hostnames are on, the full name always read
 * out (it stays the link's accessible name). */
function HostnameText({ hostname }: { hostname: string }) {
  const shown = useListPrefs((p) => p.shortHostnames) ? shortHostname(hostname) : hostname
  if (shown === hostname) return hostname
  return (
    <>
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{hostname}</span>
    </>
  )
}

function detail(s: Server) {
  return { to: '/servers/$id', params: { id: String(s.id) } } as const
}

/** What each column's cell shows; the full value is on the detail page. */
const CELLS = {
  hostname(s) {
    return (
      <Link {...detail(s)} className="block truncate font-medium leading-11 underline-offset-4 hover:underline">
        <HostnameText hostname={s.hostname} />
      </Link>
    )
  },
  provider(s) { return s.provider?.name },
  location(s) { return s.location?.name },
  price(s) { return priceText(s.price_cents, s.currency, s.term) },
  next_due(s) { return s.next_due_date ?? S.notSet },
  labels(s) { return s.labels.map((l) => l.name).join(', ') },
  flags(s) { return <ServerFlags server={s} inline /> },
  plan(s) { return s.plan },
  os(s) { return s.os?.name },
  virt(s) { return S.virts[s.virt] },
  cpu(s) { return s.cpu_cores },
  ram(s) { return s.ram_mb !== null && sizeText(s.ram_mb) },
  disk(s) { return s.disks.map((d) => `${sizeText(d.size_mb)} ${S.medias[d.media]}`).join(' + ') },
  bandwidth(s) { return s.bandwidth_mb === null ? S.unlimited : sizeText(s.bandwidth_mb) },
  port(s) { return s.port_speed_mbps !== null && portText(s.port_speed_mbps) },
  network(s) { return s.network_type && S.networkTypes[s.network_type] },
  ips(s) { return s.ips.join(', ') },
  yearly(s) {
    if (s.term === 'one_time') return null
    return s.yearly_cents === null ? S.notConverted : formatMoney(s.yearly_cents, s.display_currency)
  },
  discount(s) { return s.discount && discountText(s.discount, s.display_currency).label },
  initial_price(s) {
    return s.initial_price_cents !== null && s.initial_currency && formatMoney(s.initial_price_cents, s.initial_currency)
  },
  owned_since(s) { return s.owned_since },
  transferrable(s) { return s.transferrable ? S.yes : S.no },
} satisfies Record<ColumnId, (s: Server) => ReactNode>

type SortProps = {
  /** The column the rows are sorted by, if any; the rows come sorted. */
  sort?: SortableColumnId
  dir: SortDir
  /** A sortable header was activated. */
  onSort(id: SortableColumnId): void
}

/**
 * The list: a dense table from `md`, cards below, both in the order given; inactive servers are muted and flagged.
 * Every row links to the server's detail page.
 */
export function ServerList({ servers, ...sortProps }: { servers: Server[] } & SortProps) {
  return (
    <DenseList
      rows={servers}
      columns={COLUMNS}
      cells={CELLS}
      useColumnPrefs={useListPrefs}
      isSortable={isSortable}
      {...sortProps}
      regionLabel={S.tableRegion}
      resizeLabel={S.resizeColumn}
      link={detail}
      muted={(s) => !s.active}
      card={(s) => (
        <>
          <span className="font-medium">
            <HostnameText hostname={s.hostname} />
          </span>
          <span className="text-sm">
            {[s.provider?.name, s.location?.name].filter(Boolean).join(' · ')}
          </span>
          <span className="text-sm">
            {priceText(s.price_cents, s.currency, s.term)}
            {s.next_due_date && (
              <>
                {' · '}
                <span className="whitespace-nowrap">{S.due(s.next_due_date)}</span>
              </>
            )}
          </span>
          <ServerFlags server={s} />
        </>
      )}
    />
  )
}
