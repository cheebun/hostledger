import { queryOptions, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { ApiError, apiFetch } from '@/api/client'
import { WhoisItem, WhoisList } from './schemas'

/** Prefix of every whois query. */
export const WHOIS_KEY = ['whois'] as const

/** The stored results for `addresses` (canonical, as on the service); no request when there are none. */
export function whoisQuery(addresses: string[]) {
  return queryOptions({
    queryKey: [...WHOIS_KEY, ...addresses],
    // Canonical IPs hold only hex digits, dots and colons: nothing to encode, and the core splits on the commas.
    queryFn: ({ signal }) => apiFetch(`/api/whois?addresses=${addresses.join(',')}`, WhoisList, { signal }),
    enabled: addresses.length > 0,
  })
}

/** Runs one lookup: the item, success or the recorded failure. Throws the `ApiError` (409, 422, 429). */
export function lookupWhois(address: string) {
  return apiFetch('/api/whois/lookup', WhoisItem, { method: 'POST', json: { address } })
}

/** Seconds to wait after a `429` from `lookupWhois`; undefined for any other error. */
export function lookupRetryAfter(error: unknown): number | undefined {
  return error instanceof ApiError && error.status === 429 ? error.retryAfter : undefined
}

/** Puts a lookup's item into every cached whois list holding its address, so each card sharing the IP shows it. */
export function storeLookup(queryClient: QueryClient, item: WhoisItem): void {
  queryClient.setQueriesData<WhoisList>({ queryKey: WHOIS_KEY }, (old) => {
    if (!old?.items.some((i) => i.address === item.address)) return old
    return { ...old, items: old.items.map((i) => (i.address === item.address ? item : i)) }
  })
}

/** The Look up / Refresh mutation; read the wait of a `429` with `lookupRetryAfter(mutation.error)`. */
export function useLookup() {
  const queryClient = useQueryClient()
  return useMutation({ mutationFn: lookupWhois, onSuccess: (item) => storeLookup(queryClient, item) })
}
