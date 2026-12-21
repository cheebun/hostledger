import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MISC_KEY, miscStatsQuery, onMiscChanged } from './api'

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function stub(res: Response) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => res)
  vi.stubGlobal('fetch', fn)
  return fn
}

afterEach(() => vi.unstubAllGlobals())

const stats = { total: 3, active: 2, monthly_cents: 450, yearly_cents: 5400, currency: 'EUR', not_converted: 0 }

describe('misc stats', () => {
  const queryFn = miscStatsQuery.queryFn as (ctx: { signal: AbortSignal }) => Promise<unknown>

  it('reads the stats, and refuses a fractional count', async () => {
    const fetch = stub(json(200, stats))
    await expect(queryFn({ signal: new AbortController().signal })).resolves.toEqual(stats)
    expect(fetch.mock.calls[0][0]).toBe('/api/misc/stats')

    stub(json(200, { ...stats, not_converted: 0.5 }))
    await expect(queryFn({ signal: new AbortController().signal })).rejects.toThrow()
  })

  it('keys the stats under the misc prefix, so a write refetches them', async () => {
    expect(miscStatsQuery.queryKey.slice(0, 1)).toEqual([...MISC_KEY])
    const qc = new QueryClient()
    qc.setQueryData(miscStatsQuery.queryKey, stats)
    vi.spyOn(qc, 'refetchQueries').mockResolvedValue()
    await onMiscChanged(qc)
    expect(qc.getQueryState(miscStatsQuery.queryKey)?.isInvalidated).toBe(true)
  })
})
