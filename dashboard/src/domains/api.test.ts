import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServiceStats, serviceStatEntries } from '@/components/service/stats'
import { DOMAINS_KEY, domainStatsQuery, onDomainsChanged } from './api'

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function stub(res: Response) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => res)
  vi.stubGlobal('fetch', fn)
  return fn
}

afterEach(() => vi.unstubAllGlobals())

const stats = { total: 6, active: 4, monthly_cents: 900, yearly_cents: 10800, currency: 'USD', not_converted: 1 }

describe('domain stats', () => {
  const queryFn = domainStatsQuery.queryFn as (ctx: { signal: AbortSignal }) => Promise<unknown>

  it('reads the stats, and refuses a fractional count', async () => {
    const fetch = stub(json(200, stats))
    await expect(queryFn({ signal: new AbortController().signal })).resolves.toEqual(stats)
    expect(fetch.mock.calls[0][0]).toBe('/api/domains/stats')

    stub(json(200, { ...stats, total: 1.5 }))
    await expect(queryFn({ signal: new AbortController().signal })).rejects.toThrow()
  })

  it('keys the stats under the domains prefix, so a write refetches them', async () => {
    expect(domainStatsQuery.queryKey.slice(0, 1)).toEqual([...DOMAINS_KEY])
    const qc = new QueryClient()
    qc.setQueryData(domainStatsQuery.queryKey, stats)
    vi.spyOn(qc, 'refetchQueries').mockResolvedValue()
    await onDomainsChanged(qc)
    expect(qc.getQueryState(domainStatsQuery.queryKey)?.isInvalidated).toBe(true)
  })
})

describe('ServiceStats', () => {
  it('parses the stats without Keep', () => {
    expect(ServiceStats.parse(stats)).toEqual(stats)
    expect(ServiceStats.parse({ ...stats, keep: 3 })).toEqual(stats)
  })

  it.each(['total', 'active', 'monthly_cents', 'yearly_cents', 'not_converted', 'currency'] as const)(
    'refuses the stats without %s',
    (field) => {
      const { [field]: _, ...rest } = stats
      expect(ServiceStats.safeParse(rest).success).toBe(false)
    },
  )

  it('shows Total, Active, Monthly and Yearly, the note under the two sums only', () => {
    expect(serviceStatEntries(ServiceStats.parse(stats), '1 not converted')).toEqual([
      ['Total', '6'],
      ['Active', '4'],
      ['Monthly', '$9.00', '1 not converted'],
      ['Yearly', '$108.00', '1 not converted'],
    ])
  })
})
