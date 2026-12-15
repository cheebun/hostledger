import { queryOptions } from '@tanstack/react-query'
import { apiFetch, apiRequest } from '@/api/client'
import { z } from '@/lib/zod'
import type { CatalogKind } from '@/nav'
import { CatalogCounts, CatalogEntry, CatalogList } from './schemas'

/** Prefix of every catalogs query: invalidating it refreshes the lists and the nav counts after a mutation. */
export const CATALOGS_KEY = ['catalogs'] as const

export const countsQuery = queryOptions({
  queryKey: [...CATALOGS_KEY, 'counts'],
  queryFn: ({ signal }) => apiFetch('/api/catalogs', CatalogCounts, { signal }),
})

export const listQuery = (kind: CatalogKind) =>
  queryOptions({
    queryKey: [...CATALOGS_KEY, kind],
    queryFn: ({ signal }) => apiFetch(`/api/catalogs/${kind}`, CatalogList, { signal }),
  })

/** Find-or-create; `created` is false when an entry with the same name (any case) already existed. */
export async function createEntry(kind: CatalogKind, name: string) {
  const { status, data } = await apiRequest(`/api/catalogs/${kind}`, CatalogEntry, { method: 'POST', json: { name } })
  return { entry: data, created: status === 201 }
}

export const renameEntry = (kind: CatalogKind, id: number, name: string) =>
  apiFetch(`/api/catalogs/${kind}/${id}`, CatalogEntry, { method: 'PATCH', json: { name } })

export const deleteEntry = (kind: CatalogKind, id: number) =>
  apiFetch(`/api/catalogs/${kind}/${id}`, z.undefined(), { method: 'DELETE' })
