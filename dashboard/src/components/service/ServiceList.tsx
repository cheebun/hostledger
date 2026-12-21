import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { DenseList, type DenseListProps } from '@/components/list/DenseList'
import { discountText, formatMoney, type Discount, type Term } from '@/lib/money'
import { cn } from '@/lib/utils'
import { strings } from '@/strings'
import { priceText } from './price'

const S = strings.service

/** The fields of a domain or misc service the shared cells and the card read. */
export type ServiceItem = {
  id: number
  name: string
  active: boolean
  auto_renew: boolean
  price_cents: number
  currency: string
  term: Term
  next_due_date: string | null
  labels: { name: string }[]
  ips: string[]
  owned_since: string | null
  display_currency: string
  yearly_cents: number | null
  discount: Discount | null
}

type Cell<Row> = (row: Row) => ReactNode

/** The columns both service types share, by column id; the due date's id differs per type (`dueCell`). */
type SharedId = 'name' | 'price' | 'labels' | 'flags' | 'ips' | 'yearly' | 'discount' | 'owned_since'

// One badge's look, for the list's flags, the detail heading's Inactive badge and the IPs card's IPv4 / IPv6 badge.
export const BADGE = 'rounded-sm border px-1.5 py-0.5 font-medium text-foreground text-xs'

/** The "Inactive" badge of a detail page's heading. */
export function InactiveBadge() {
  return <span className={cn('w-fit', BADGE)}>{S.inactive}</span>
}

/** Inactive and Auto-renew as badges, in that order; nothing when neither is set. `inline` keeps them to one line
 * (table cells), as the servers flags do; the cards let them wrap. */
export function ServiceFlags({ item, inline = false }: { item: ServiceItem; inline?: boolean }) {
  const set = [!item.active && S.inactive, item.auto_renew && strings.price.autoRenew].filter((f) => f !== false)
  if (set.length === 0) return null
  return (
    // h-5.5 is one badge: text-xs line (16 px) + py-0.5 + border.
    <ul aria-label={S.flags} className={cn('flex flex-wrap gap-x-1.5', inline ? 'h-5.5 overflow-hidden' : 'gap-y-1.5')}>
      {set.map((label) => (
        <li key={label} className={cn(BADGE, inline && 'min-w-0 truncate')}>
          {label}
        </li>
      ))}
    </ul>
  )
}

/** The due date cell (Expires / Next due), "Not set" without one. */
export function dueCell(item: ServiceItem): ReactNode {
  return item.next_due_date ?? S.notSet
}

type ServiceListProps<Row extends ServiceItem, Id extends string, Sortable extends Id> = Omit<
  DenseListProps<Row, Id, Sortable>,
  'cells' | 'link' | 'muted' | 'card'
> & {
  /** The detail route every row links to. */
  to: '/domains/$id' | '/services/$id'
  /** The type's own cells: every column the shared ones don't cover, the due date (`dueCell`) included. */
  cells: Record<Exclude<Id, SharedId>, Cell<Row>>
  /** The card's second line: the registrar or provider. */
  provider(row: Row): string
  /** The card's due date words ("Expires …" / "Due …"). */
  dueOn(date: string): string
}

/**
 * A service type's dense list: a table from `md`, cards below (spec decision 22: name, registrar / provider, price ·
 * due date, flags), both in the order given; inactive items are muted and flagged. Cut cells end in an ellipsis with
 * no `title` (spec decision 20); the full values are on the detail page and in the cards.
 */
export function ServiceList<Row extends ServiceItem, Id extends string, Sortable extends Id>({
  to,
  cells,
  provider,
  dueOn,
  ...listProps
}: ServiceListProps<Row, Id, Sortable>) {
  function detail(item: Row) {
    return { to, params: { id: String(item.id) } } as const
  }

  const shared: Record<SharedId, Cell<Row>> = {
    name(r) {
      return (
        <Link {...detail(r)} className="block truncate font-medium leading-11 underline-offset-4 hover:underline">
          {r.name}
        </Link>
      )
    },
    price(r) { return priceText(r.price_cents, r.currency, r.term) },
    labels(r) { return r.labels.map((l) => l.name).join(', ') },
    flags(r) { return <ServiceFlags item={r} inline /> },
    ips(r) { return r.ips.join(', ') },
    yearly(r) {
      if (r.term === 'one_time') return null
      return r.yearly_cents === null ? S.notConverted : formatMoney(r.yearly_cents, r.display_currency)
    },
    discount(r) { return r.discount && discountText(r.discount, r.display_currency).label },
    owned_since(r) { return r.owned_since },
  }

  return (
    <DenseList
      {...listProps}
      // The two parts cover every id between them; TS can't see `SharedId | Exclude<Id, SharedId>` as `Id`.
      cells={{ ...shared, ...cells } as Record<Id, Cell<Row>>}
      link={detail}
      muted={(r) => !r.active}
      card={(r) => (
        <>
          <span className="font-medium">{r.name}</span>
          <span className="text-sm">{provider(r)}</span>
          <span className="text-sm">
            {priceText(r.price_cents, r.currency, r.term)}
            {r.next_due_date && (
              <>
                {' · '}
                <span className="whitespace-nowrap">{dueOn(r.next_due_date)}</span>
              </>
            )}
          </span>
          <ServiceFlags item={r} />
        </>
      )}
    />
  )
}
