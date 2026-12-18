import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { ApiError, apiFetch } from '@/api/client'
import { CATALOGS_KEY } from '@/catalogs/api'
import type { Term } from '@/lib/money'
import { z } from '@/lib/zod'
import { Server, ServerList, ServerStats, type Media, type NetworkType, type Virt } from './schemas'

/** Prefix of every servers query. */
export const SERVERS_KEY = ['servers'] as const

/** The `POST` / `PUT` body: the stored fields, catalog and label references as ids. `null` = not set. */
export type ServerRequest = {
  hostname: string
  plan: string
  provider_id: number | null
  location_id: number | null
  os_id: number | null
  virt: Virt
  cpu_cores: number | null
  cpu_model: string
  ram_mb: number | null
  disks: { size_mb: number | null; media: Media }[]
  bandwidth_mb: number | null
  port_speed_mbps: number | null
  network_type: NetworkType | null
  price_cents: number
  currency: string | null
  term: Term | null
  next_due_date: string | null
  auto_renew: boolean
  original_price_cents: number | null
  original_currency: string | null
  original_term: Term | null
  /** Update only: the core refuses them on create. */
  initial_price_cents?: number | null
  initial_currency?: string | null
  promo: boolean
  flash: boolean
  keep: boolean
  active: boolean
  transferrable: boolean
  show_public: boolean
  owned_since: string | null
  labels: number[]
  ips: string[]
  notes: string
}

// shortcut: one request, no paging UI; page when anyone has more than 1000 servers.
export const serversQuery = queryOptions({
  queryKey: [...SERVERS_KEY, 'list'],
  queryFn: ({ signal }) => apiFetch('/api/servers?limit=1000', ServerList, { signal }),
})

/** Under `SERVERS_KEY`, so `onServersChanged` refreshes it with the list. */
export const serverStatsQuery = queryOptions({
  queryKey: [...SERVERS_KEY, 'stats'],
  queryFn: ({ signal }) => apiFetch('/api/servers/stats', ServerStats, { signal }),
})

export const serverQuery = (id: number) =>
  queryOptions({
    queryKey: [...SERVERS_KEY, id],
    queryFn: ({ signal }) => apiFetch(`/api/servers/${id}`, Server, { signal }),
  })

/** Route loader for an `$id` param: the server, or the not-found page for a malformed or unknown id. */
export async function loadServer(queryClient: QueryClient, param: string): Promise<Server> {
  const id = Number(param)
  if (!/^\d+$/.test(param) || !Number.isSafeInteger(id)) throw notFound()
  try {
    return await queryClient.fetchQuery(serverQuery(id))
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) throw notFound()
    throw e
  }
}

export const createServer = (body: ServerRequest) =>
  apiFetch('/api/servers', Server, { method: 'POST', json: body })

export const updateServer = (id: number, body: ServerRequest) =>
  apiFetch(`/api/servers/${id}`, Server, { method: 'PUT', json: body })

export const deleteServer = (id: number) => apiFetch(`/api/servers/${id}`, z.undefined(), { method: 'DELETE' })

/** After a write: refresh the servers and the catalog `used` counts. A deleted server's query is dropped, not
 * refetched into a 404, and it leaves the cached list at once, so the list never shows it while refetching. */
export async function onServersChanged(queryClient: QueryClient, deletedId?: number): Promise<void> {
  if (deletedId !== undefined) {
    queryClient.removeQueries({ queryKey: serverQuery(deletedId).queryKey })
    queryClient.setQueryData(serversQuery.queryKey, (old) => {
      const items = old?.items.filter((s) => s.id !== deletedId)
      return old && items && { items, total: old.total - (old.items.length - items.length) }
    })
  }
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: SERVERS_KEY }),
    queryClient.invalidateQueries({ queryKey: CATALOGS_KEY }),
  ])
}
