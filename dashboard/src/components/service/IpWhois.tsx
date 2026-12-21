import { useQuery } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { strings } from '@/strings'
import { lookupRetryAfter, useLookup, whoisQuery } from '@/whois/api'
import { ipVersion, whoisDates, whoisLine } from '@/whois/format'
import type { WhoisItem } from '@/whois/schemas'
import { BADGE } from './ServiceList'

const W = strings.whois
// 44 px touch targets at every width.
const BUTTON_CLASS = 'h-11 min-w-11 sm:h-11'

function lookupError(e: unknown): string {
  if (!(e instanceof ApiError)) return strings.api.unexpected
  if (e.status === 429) return W.retryIn(lookupRetryAfter(e))
  if (e.status === 409) return W.disabled
  const field = e.fields?.address
  return field ? (W.errors[field] ?? field) : e.message
}

/** The IPs card's list: each address with its version badge and stored whois result, a Look up / Refresh button
 * while lookups are on and the address is public, and the note naming where lookups go. */
export function IpWhoisList({ ips }: { ips: string[] }) {
  const whois = useQuery(whoisQuery(ips))
  const items = new Map(whois.data?.items.map((i) => [i.address, i]))
  const canLookUp = whois.data?.enabled === true && whois.data.items.some((i) => i.public)

  return (
    <>
      <ul className="flex flex-col gap-3">
        {ips.map((ip) => (
          <IpWhoisRow key={ip} address={ip} item={items.get(ip)} enabled={whois.data?.enabled === true} />
        ))}
      </ul>
      {whois.isError && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-destructive-foreground text-sm">{W.loadFailed}</p>
          <Button variant="outline" className={BUTTON_CLASS} loading={whois.isFetching} onClick={() => void whois.refetch()}>
            {W.retry}
          </Button>
        </div>
      )}
      {canLookUp && whois.data?.source && <p className="text-muted-foreground text-xs">{W.source(whois.data.source)}</p>}
      {whois.data?.enabled === false && <p className="text-muted-foreground text-xs">{W.disabled}</p>}
    </>
  )
}

/** One address: badge and address, then (once loaded) the failure, the whois line or its absence, the lookup date,
 * and the button with its status. */
function IpWhoisRow({ address, item, enabled }: { address: string; item?: WhoisItem; enabled: boolean }) {
  const lookup = useLookup()
  const dates = item && whoisDates(item)
  const button = enabled && item?.public === true

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn('shrink-0', BADGE)}>{ipVersion(address)}</span>
          <span className="min-w-0 wrap-anywhere font-mono text-sm">{address}</span>
        </p>
        {dates?.failed && <p className="text-destructive-foreground text-sm">{W.failed(dates.failed)}</p>}
        {item && (
          <p className={cn('wrap-anywhere text-sm', !whoisLine(item) && 'text-muted-foreground')}>
            {item.public ? (whoisLine(item) ?? W.notLookedUp) : W.notPublic}
          </p>
        )}
        {dates?.lookedUp && (
          <p className="text-muted-foreground text-xs">
            {dates.stale ? `${W.lookedUp(dates.lookedUp)} · ${W.stale}` : W.lookedUp(dates.lookedUp)}
          </p>
        )}
        {button && (
          <p role="status" className="text-sm empty:sr-only">
            {lookup.isError ? lookupError(lookup.error) : ''}
          </p>
        )}
      </div>
      {button && (
        <Button
          variant="outline"
          className={BUTTON_CLASS}
          loading={lookup.isPending}
          aria-label={item.fetched_at === null ? W.lookUpName(address) : W.refreshName(address)}
          onClick={() => lookup.mutate(address)}
        >
          {item.fetched_at === null ? W.lookUp : W.refresh}
        </Button>
      )}
    </li>
  )
}
