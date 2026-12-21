import type { WhoisItem } from './schemas'

/** A result this many days old "may be out of date". */
export const STALE_DAYS = 90

const DAY_SECONDS = 86_400

/** The badge text, from the stored canonical address: a `:` means IPv6, so `::ffff:192.0.2.1` is IPv6 as stored. */
export function ipVersion(address: string): 'IPv4' | 'IPv6' {
  return address.includes(':') ? 'IPv6' : 'IPv4'
}

/** `JP · Tokyo, Kanto · AS2516 KDDI`: country code (else name), city and region (once when equal), ASN and
 * organisation (else ISP). Missing parts are left out; null when nothing is known. */
export function whoisLine(item: WhoisItem): string | null {
  const place = [item.city, item.region === item.city ? null : item.region].filter(Boolean).join(', ')
  const network = [item.asn === null ? null : `AS${item.asn}`, item.org ?? item.isp].filter(Boolean).join(' ')
  return [item.country_code ?? item.country, place, network].filter(Boolean).join(' · ') || null
}

export type WhoisDates = {
  /** UTC day of the last success, `YYYY-MM-DD`. */
  lookedUp: string | null
  /** The success is `STALE_DAYS` or more old. */
  stale: boolean
  /** UTC day of a failure newer than the last success. */
  failed: string | null
}

/** The date line's parts, judged at `now` (Unix seconds). */
export function whoisDates(item: WhoisItem, now = Date.now() / 1000): WhoisDates {
  const { fetched_at: ok, last_error_at: err } = item
  return {
    lookedUp: ok === null ? null : utcDay(ok),
    stale: ok !== null && now - ok >= STALE_DAYS * DAY_SECONDS,
    failed: err !== null && (ok === null || err > ok) ? utcDay(err) : null,
  }
}

function utcDay(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10)
}
