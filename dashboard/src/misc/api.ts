import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { ApiError, apiFetch } from '@/api/client'
import { CATALOGS_KEY } from '@/catalogs/api'
import { ServiceStats } from '@/components/service/stats'
import type { Term } from '@/lib/money'
import { z } from '@/lib/zod'
import { Misc, MiscList } from './schemas'

/** Prefix of every misc query. */
export const MISC_KEY = ['misc'] as const

/** The `POST` / `PUT` body: the stored fields, provider and label references as ids. `null` = not set. */
export type MiscRequest = {
  name: string
  /** `null`: no provider. */
  provider_id: number | null
  price_cents: number
  currency: string | null
  term: Term | null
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

// shortcut: one request, no paging UI; page when anyone has more than 1000 misc services.
export const miscListQuery = queryOptions({
  queryKey: [...MISC_KEY, 'list'],
  queryFn: ({ signal }) => apiFetch('/api/misc?limit=1000', MiscList, { signal }),
})

/** Under `MISC_KEY`, so `onMiscChanged` refreshes it with the list. */
export const miscStatsQuery = queryOptions({
  queryKey: [...MISC_KEY, 'stats'],
  queryFn: ({ signal }) => apiFetch('/api/misc/stats', ServiceStats, { signal }),
})

export function miscQuery(id: number) {
  return queryOptions({
    queryKey: [...MISC_KEY, id],
    queryFn: ({ signal }) => apiFetch(`/api/misc/${id}`, Misc, { signal }),
  })
}

/** Route loader for an `$id` param: the misc service, or the not-found page for a malformed or unknown id. */
export async function loadMisc(queryClient: QueryClient, param: string): Promise<Misc> {
  const id = Number(param)
  if (!/^\d+$/.test(param) || !Number.isSafeInteger(id)) throw notFound()
  try {
    return await queryClient.fetchQuery(miscQuery(id))
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) throw notFound()
    throw e
  }
}

export function createMisc(body: MiscRequest) {
  return apiFetch('/api/misc', Misc, { method: 'POST', json: body })
}

export function updateMisc(id: number, body: MiscRequest) {
  return apiFetch(`/api/misc/${id}`, Misc, { method: 'PUT', json: body })
}

export function deleteMisc(id: number) {
  return apiFetch(`/api/misc/${id}`, z.undefined(), { method: 'DELETE' })
}

/** After a write: refresh the misc services and the catalog `used` counts (provider, labels). A deleted service's
 * query is dropped, not refetched into a 404, and it leaves the cached list at once. */
export async function onMiscChanged(queryClient: QueryClient, deletedId?: number): Promise<void> {
  if (deletedId !== undefined) {
    queryClient.removeQueries({ queryKey: miscQuery(deletedId).queryKey })
    queryClient.setQueryData(miscListQuery.queryKey, (old) => {
      const items = old?.items.filter((m) => m.id !== deletedId)
      return old && items && { items, total: old.total - (old.items.length - items.length) }
    })
  }
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: MISC_KEY }),
    queryClient.invalidateQueries({ queryKey: CATALOGS_KEY }),
  ])
}
