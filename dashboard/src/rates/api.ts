import { queryOptions } from '@tanstack/react-query'
import { apiFetch } from '@/api/client'
import { Currencies, Rates, RefreshStarted } from './schemas'

export const ratesQuery = queryOptions({
  queryKey: ['rates'],
  queryFn: ({ signal }) => apiFetch('/api/rates', Rates, { signal }),
})

export const POLL_MS = 2_000
export const POLLS = 5

/** Starts a fetch, then polls `/api/rates` until it finishes (`fetched_at` or `last_error_at` changes): the new rates,
 * or `undefined` when the fetch is still running after `POLLS` × `POLL_MS`. Throws the refresh's `ApiError`. */
export async function refreshAndWait(before: Rates): Promise<Rates | undefined> {
  await apiFetch('/api/rates/refresh', RefreshStarted, { method: 'POST' })
  for (let i = 0; i < POLLS; i++) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    const after = await apiFetch('/api/rates', Rates)
    if (after.fetched_at !== before.fetched_at || after.last_error_at !== before.last_error_at) return after
  }
  return undefined
}

/** `GET /api/currencies`: the seven common codes first, then every other code with a stored rate. */
export const currenciesQuery = queryOptions({
  queryKey: ['currencies'],
  queryFn: ({ signal }) => apiFetch('/api/currencies', Currencies, { signal }),
})
