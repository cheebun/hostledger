import { useId, type ReactNode } from 'react'
import { DiscountBadge } from '@/components/price/DiscountBadge'
import { formatMoney, type Discount, type Term } from '@/lib/money'
import { strings } from '@/strings'

const S = strings.servers
const P = strings.price

/** A detail card with its heading as the accessible name; `wide` spans both columns ≥ `md`. */
export function Card({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  const id = useId()
  return (
    <section
      aria-labelledby={id}
      className={`flex min-w-0 flex-col gap-3 rounded-xl border p-4 ${wide ? 'md:col-span-2' : ''}`}
    >
      <h2 id={id} className="font-semibold text-lg">
        {title}
      </h2>
      {children}
    </section>
  )
}

export function Terms({ children }: { children: ReactNode }) {
  return <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)]">{children}</dl>
}

/** A term and its value; an empty value shows "Not set". */
export function Item({ term, children }: { term: string; children: ReactNode }) {
  const empty = children === null || children === undefined || children === false || children === ''
  return (
    <div className="contents">
      <dt className="text-muted-foreground text-sm">{term}</dt>
      <dd className="min-w-0 wrap-anywhere text-sm">{empty ? S.notSet : children}</dd>
    </div>
  )
}

export function yesNo(on: boolean) {
  return on ? S.yes : S.no
}

/** The price fields of an item response, with the core's computed money. */
type PricedItem = {
  price_cents: number
  currency: string
  term: Term
  next_due_date: string | null
  auto_renew: boolean
  original_price_cents: number | null
  original_currency: string | null
  original_term: Term | null
  display_currency: string
  monthly_cents: number | null
  yearly_cents: number | null
  discount: Discount | null
}

/** The Price card: native price, monthly / yearly (recurring only), due date (labelled per type), auto-renew,
 * original price with its discount, then any type's extras. */
export function PriceCard({ item, dueLabel, children }: { item: PricedItem; dueLabel: string; children?: ReactNode }) {
  const recurring = item.term !== 'one_time'
  function converted(cents: number | null) {
    return cents === null ? S.notConverted : formatMoney(cents, item.display_currency)
  }

  return (
    <Card title={S.sections.price}>
      <Terms>
        <Item term={P.amount}>{S.priceTerm(formatMoney(item.price_cents, item.currency), P.terms[item.term])}</Item>
        {recurring && <Item term={S.monthly}>{converted(item.monthly_cents)}</Item>}
        {recurring && <Item term={S.yearly}>{converted(item.yearly_cents)}</Item>}
        <Item term={dueLabel}>{item.next_due_date}</Item>
        {recurring && <Item term={P.autoRenew}>{yesNo(item.auto_renew)}</Item>}
        <Item term={P.original}>
          {item.original_price_cents !== null && item.original_currency && item.original_term && (
            <span className="flex flex-col gap-1">
              <span>
                {S.priceTerm(formatMoney(item.original_price_cents, item.original_currency), P.terms[item.original_term])}
              </span>
              {item.discount && <DiscountBadge discount={item.discount} currency={item.display_currency} />}
            </span>
          )}
        </Item>
        {children}
      </Terms>
    </Card>
  )
}

/** The Labels, IPs and Notes cards. */
export function AttachCards({ item }: { item: { labels: { id: number; name: string }[]; ips: string[]; notes: string } }) {
  return (
    <>
      <Card title={S.labels}>
        {item.labels.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {item.labels.map((l) => (
              <li key={l.id} className="min-w-0 wrap-anywhere rounded-sm border px-2 py-0.5 text-sm">
                {l.name}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">{S.noLabels}</p>
        )}
      </Card>

      <Card title={S.ips}>
        {item.ips.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {item.ips.map((ip) => (
              <li key={ip} className="wrap-anywhere font-mono text-sm">
                {ip}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">{S.noIps}</p>
        )}
      </Card>

      <Card title={S.notes} wide>
        {/* Text, never HTML; pre-wrap keeps the line breaks. */}
        {item.notes ? (
          <p className="wrap-anywhere whitespace-pre-wrap text-sm">{item.notes}</p>
        ) : (
          <p className="text-muted-foreground text-sm">{S.noNotes}</p>
        )}
      </Card>
    </>
  )
}
