import { Link } from '@tanstack/react-router'
import { formatMoney } from '@/lib/money'
import { strings } from '@/strings'
import type { Server } from './schemas'

const S = strings.servers

/** "$12.50 · Monthly": the native price with its term. */
export const priceText = (s: Server) => S.priceTerm(formatMoney(s.price_cents, s.currency), strings.price.terms[s.term])

/** Inactive, Promo, Flash and Keep as badges, in that order; nothing when none is set. */
export function ServerFlags({ server }: { server: Server }) {
  const flags = [
    [!server.active, S.inactive],
    [server.promo, S.promo],
    [server.flash, S.flash],
    [server.keep, S.keep],
  ] as const
  const set = flags.filter(([on]) => on).map(([, label]) => label)
  if (set.length === 0) return null
  return (
    <ul aria-label={S.flags} className="flex flex-wrap gap-1.5">
      {set.map((label) => (
        <li key={label} className="rounded-sm border px-1.5 py-0.5 font-medium text-foreground text-xs">
          {label}
        </li>
      ))}
    </ul>
  )
}

const CELL = 'p-2 align-middle'

/**
 * Part 1 list: a table from `md`, cards below; inactive servers are muted and flagged. Every row links to the
 * server's detail page. Long values wrap anywhere, so nothing overflows.
 */
export function ServerList({ servers }: { servers: Server[] }) {
  const detail = (s: Server) => ({ to: '/servers/$id', params: { id: String(s.id) } }) as const
  return (
    <>
      <table className="hidden w-full table-fixed wrap-anywhere text-sm md:table">
        <thead>
          <tr className="border-b text-start text-muted-foreground">
            <th className={`${CELL} w-1/4 text-start font-medium`}>{S.hostname}</th>
            <th className={`${CELL} text-start font-medium`}>{S.provider}</th>
            <th className={`${CELL} text-start font-medium`}>{S.location}</th>
            <th className={`${CELL} text-start font-medium`}>{strings.price.amount}</th>
            <th className={`${CELL} text-start font-medium`}>{S.nextDue}</th>
            <th className={`${CELL} text-start font-medium`}>{S.flags}</th>
          </tr>
        </thead>
        <tbody>
          {servers.map((s) => (
            <tr key={s.id} className={s.active ? 'border-b' : 'border-b text-muted-foreground'}>
              <td className={CELL}>
                <Link {...detail(s)} className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline">
                  {s.hostname}
                </Link>
              </td>
              <td className={CELL}>{s.provider?.name}</td>
              <td className={CELL}>{s.location?.name}</td>
              <td className={CELL}>{priceText(s)}</td>
              <td className={CELL}>{s.next_due_date ?? S.notSet}</td>
              <td className={CELL}>
                <ServerFlags server={s} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col gap-3 md:hidden">
        {servers.map((s) => (
          <li key={s.id}>
            <Link
              {...detail(s)}
              className={`flex flex-col gap-1 rounded-lg border p-3 wrap-anywhere hover:bg-accent ${s.active ? '' : 'text-muted-foreground'}`}
            >
              <span className="font-medium">{s.hostname}</span>
              <span className="text-sm">
                {[s.provider?.name, s.location?.name].filter(Boolean).join(' · ')}
              </span>
              <span className="text-sm">
                {priceText(s)}
                {s.next_due_date && ` · ${S.due(s.next_due_date)}`}
              </span>
              <ServerFlags server={s} />
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
