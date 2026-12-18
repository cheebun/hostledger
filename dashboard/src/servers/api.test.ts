import { QueryClient } from '@tanstack/react-query'
import { isNotFound } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { CATALOGS_KEY } from '@/catalogs/api'
import {
  SERVERS_KEY,
  createServer,
  deleteServer,
  loadServer,
  onServersChanged,
  serverQuery,
  serverStatsQuery,
  serversQuery,
  updateServer,
  type ServerRequest,
} from './api'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function stub(res: Response) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => res)
  vi.stubGlobal('fetch', fn)
  return fn
}

afterEach(() => vi.unstubAllGlobals())

const body = { hostname: 'a', labels: [], ips: [], disks: [] } as unknown as ServerRequest
const refused = { error: 'validation failed', fields: { hostname: 'required' } }

describe('servers api', () => {
  it('lists up to 1000 servers in one request', async () => {
    const fetch = stub(json(200, { items: [], total: 0 }))
    const queryFn = serversQuery.queryFn as (ctx: { signal: AbortSignal }) => Promise<unknown>
    await expect(queryFn({ signal: new AbortController().signal })).resolves.toEqual({ items: [], total: 0 })
    expect(fetch.mock.calls[0][0]).toBe('/api/servers?limit=1000')
  })

  it('keys every query under the servers prefix', () => {
    expect(serversQuery.queryKey.slice(0, 1)).toEqual([...SERVERS_KEY])
    expect(serverQuery(7).queryKey).toEqual([...SERVERS_KEY, 7])
    // So onServersChanged refreshes the stat row too.
    expect(serverStatsQuery.queryKey.slice(0, 1)).toEqual([...SERVERS_KEY])
  })

  it('reads the stats, and refuses a fractional count', async () => {
    const stats = { total: 6, active: 4, keep: 3, monthly_cents: 900, yearly_cents: 10800, currency: 'USD', not_converted: 1 }
    const fetch = stub(json(200, stats))
    const queryFn = serverStatsQuery.queryFn as (ctx: { signal: AbortSignal }) => Promise<unknown>
    await expect(queryFn({ signal: new AbortController().signal })).resolves.toEqual(stats)
    expect(fetch.mock.calls[0][0]).toBe('/api/servers/stats')

    stub(json(200, { ...stats, total: 1.5 }))
    await expect(queryFn({ signal: new AbortController().signal })).rejects.toThrow()
  })

  it('creates with POST and updates with PUT, passing a 422 through with its fields', async () => {
    const fetch = stub(json(422, refused))
    const err = await createServer(body).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).fields).toEqual({ hostname: 'required' })
    expect(fetch.mock.calls[0][0]).toBe('/api/servers')
    expect(fetch.mock.calls[0][1]?.method).toBe('POST')
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(body)

    const put = stub(json(422, refused))
    await expect(updateServer(7, body)).rejects.toBeInstanceOf(ApiError)
    expect(put.mock.calls[0][0]).toBe('/api/servers/7')
    expect(put.mock.calls[0][1]?.method).toBe('PUT')
  })

  it('deletes with DELETE and resolves on 204', async () => {
    const fetch = stub(new Response(null, { status: 204 }))
    await expect(deleteServer(7)).resolves.toBeUndefined()
    expect(fetch.mock.calls[0][0]).toBe('/api/servers/7')
    expect(fetch.mock.calls[0][1]?.method).toBe('DELETE')
  })

  it('a 404 for one server is an ApiError with that status', async () => {
    stub(json(404, { error: 'not found' }))
    const queryFn = serverQuery(9).queryFn as (ctx: { signal: AbortSignal }) => Promise<unknown>
    await expect(queryFn({ signal: new AbortController().signal })).rejects.toMatchObject({ status: 404 })
  })
})

describe('onServersChanged', () => {
  it('refreshes the server queries and the catalog counts, and drops a deleted server', async () => {
    const qc = new QueryClient()
    qc.setQueryData(serverQuery(7).queryKey, { id: 7 } as never)
    qc.setQueryData(serverQuery(8).queryKey, { id: 8 } as never)
    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    await onServersChanged(qc, 7)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: SERVERS_KEY })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: CATALOGS_KEY })
    expect(qc.getQueryData(serverQuery(7).queryKey)).toBeUndefined()
    expect(qc.getQueryData(serverQuery(8).queryKey)).toEqual({ id: 8 })
  })

  it('drops a deleted server from the cached list, so the list never shows it again', async () => {
    const qc = new QueryClient()
    qc.setQueryData(serversQuery.queryKey, { items: [{ id: 7 }, { id: 8 }], total: 2 } as never)
    vi.spyOn(qc, 'invalidateQueries').mockResolvedValue()
    await onServersChanged(qc, 7)
    expect(qc.getQueryData(serversQuery.queryKey)).toEqual({ items: [{ id: 8 }], total: 1 })
  })
})

describe('loadServer', () => {
  const server = { ...JSON.parse(JSON.stringify(body)), id: 7 }

  it('throws not-found for an id that is not a positive whole number, without a request', async () => {
    const fetch = stub(json(200, server))
    for (const param of ['abc', '1.5', '-1', '', '99999999999999999999']) {
      const err = await loadServer(new QueryClient(), param).catch((e: unknown) => e)
      expect(isNotFound(err), param).toBe(true)
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('throws not-found on a 404 and passes other failures through', async () => {
    stub(json(404, { error: 'not found' }))
    expect(isNotFound(await loadServer(new QueryClient(), '9').catch((e: unknown) => e))).toBe(true)
    stub(json(500, { error: 'internal error' }))
    await expect(loadServer(new QueryClient(), '9')).rejects.toMatchObject({ status: 500 })
  })
})
