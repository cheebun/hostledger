import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { ApiError, apiFetch } from '@/api/client'
import { CATALOGS_KEY } from '@/catalogs/api'
import { ServiceStats } from '@/components/service/stats'
import type { Term } from '@/lib/money'
import { z } from '@/lib/zod'
import { Domain, DomainList } from './schemas'

/** Prefix of every domains query. */
export const DOMAINS_KEY = ['domains'] as const

/** The `POST` / `PUT` body: the stored fields, registrar and label references as ids. `null` = not set. */
export type DomainRequest = {
  name: string
  registrar_id: number | null
  ns1: string | null
  ns2: string | null
  ns3: string | null
  price_cents: number
  currency: string | null
  term: Term | null
  /** The expiry date. */
  next_due_date: string | null
  auto_renew: boolean
  original_price_cents: number | null
  original_currency: string | null
  original_term: Term | null
  active: boolean
  owned_since: string | null
  labels: number[]
  ips: string[]
  notes: string
}

// shortcut: one request, no paging UI; page when anyone has more than 1000 domains.
export const domainsQuery = queryOptions({
  queryKey: [...DOMAINS_KEY, 'list'],
  queryFn: ({ signal }) => apiFetch('/api/domains?limit=1000', DomainList, { signal }),
})

/** Under `DOMAINS_KEY`, so `onDomainsChanged` refreshes it with the list. */
export const domainStatsQuery = queryOptions({
  queryKey: [...DOMAINS_KEY, 'stats'],
  queryFn: ({ signal }) => apiFetch('/api/domains/stats', ServiceStats, { signal }),
})

export function domainQuery(id: number) {
  return queryOptions({
    queryKey: [...DOMAINS_KEY, id],
    queryFn: ({ signal }) => apiFetch(`/api/domains/${id}`, Domain, { signal }),
  })
}

/** Route loader for an `$id` param: the domain, or the not-found page for a malformed or unknown id. */
export async function loadDomain(queryClient: QueryClient, param: string): Promise<Domain> {
  const id = Number(param)
  if (!/^\d+$/.test(param) || !Number.isSafeInteger(id)) throw notFound()
  try {
    return await queryClient.fetchQuery(domainQuery(id))
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) throw notFound()
    throw e
  }
}

export function createDomain(body: DomainRequest) {
  return apiFetch('/api/domains', Domain, { method: 'POST', json: body })
}

export function updateDomain(id: number, body: DomainRequest) {
  return apiFetch(`/api/domains/${id}`, Domain, { method: 'PUT', json: body })
}

export function deleteDomain(id: number) {
  return apiFetch(`/api/domains/${id}`, z.undefined(), { method: 'DELETE' })
}

/** After a write: refresh the domains and the catalog `used` counts (registrar, labels). A deleted domain's query is
 * dropped, not refetched into a 404, and it leaves the cached list at once. */
export async function onDomainsChanged(queryClient: QueryClient, deletedId?: number): Promise<void> {
  if (deletedId !== undefined) {
    queryClient.removeQueries({ queryKey: domainQuery(deletedId).queryKey })
    queryClient.setQueryData(domainsQuery.queryKey, (old) => {
      const items = old?.items.filter((d) => d.id !== deletedId)
      return old && items && { items, total: old.total - (old.items.length - items.length) }
    })
  }
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: DOMAINS_KEY }),
    queryClient.invalidateQueries({ queryKey: CATALOGS_KEY }),
  ])
}
