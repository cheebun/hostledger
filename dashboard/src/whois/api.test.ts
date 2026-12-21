import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { lookupRetryAfter, lookupWhois, storeLookup, WHOIS_KEY, whoisQuery } from './api'
import { WhoisItem, WhoisList } from './schemas'

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}

function stub(res: Response) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => res)
  vi.stubGlobal('fetch', fn)
  return fn
}

afterEach(() => vi.unstubAllGlobals())

const blank = {
  country: null,
  country_code: null,
  region: null,
  city: null,
  asn: null,
  org: null,
  isp: null,
  fetched_at: null,
  last_error_at: null,
  last_error: null,
}
const v4: WhoisItem = { address: '203.0.114.7', public: true, ...blank }
const v6: WhoisItem = {
  address: '2400:4050::1',
  public: true,
  ...blank,
  country: 'Japan',
  country_code: 'JP',
  region: 'Tokyo',
  city: 'Tokyo',
  asn: 2516,
  org: 'KDDI',
  isp: 'KDDI Corporation',
  fetched_at: 1_797_811_200,
}
const priv: WhoisItem = { address: '10.0.0.1', public: false, ...blank }
const list: WhoisList = { enabled: true, source: 'ipwho.is', items: [v4, v6, priv] }

describe('schemas', () => {
  it('accept the spec shapes', () => {
    expect(WhoisList.parse(list)).toEqual(list)
    expect(WhoisList.parse({ enabled: false, source: null, items: [] })).toEqual({
      enabled: false,
      source: null,
      items: [],
    })
    const failed = { ...v6, last_error_at: 1_798_300_000, last_error: 'HTTP 500' }
    expect(WhoisItem.parse(failed)).toEqual(failed)
  })

  it.each([
    ['a fractional asn', { ...v6, asn: 2516.5 }],
    ['a string asn', { ...v6, asn: '2516' }],
    ['a fractional fetched_at', { ...v6, fetched_at: 1.5 }],
    ['a fractional last_error_at', { ...v6, last_error_at: 1.5 }],
    ['a missing public', { ...v6, public: undefined }],
    ['a non-boolean public', { ...v6, public: 'yes' }],
    ['a missing asn', { ...v6, asn: undefined }],
  ])('the item refuses %s', (_, item) => {
    expect(WhoisItem.safeParse(item).success).toBe(false)
  })

  it('the list refuses a missing enabled or source', () => {
    expect(WhoisList.safeParse({ source: 'ipwho.is', items: [] }).success).toBe(false)
    expect(WhoisList.safeParse({ enabled: true, items: [] }).success).toBe(false)
  })
})

describe('whoisQuery', () => {
  const signal = new AbortController().signal

  it('keys by the addresses and reads them comma-separated, colons unencoded', async () => {
    const q = whoisQuery(['203.0.114.7', '2400:4050::1', '10.0.0.1'])
    expect(q.queryKey).toEqual([...WHOIS_KEY, '203.0.114.7', '2400:4050::1', '10.0.0.1'])
    expect(q.enabled).toBe(true)
    const fetch = stub(json(200, list))
    const queryFn = q.queryFn as (ctx: { signal: AbortSignal }) => Promise<unknown>
    await expect(queryFn({ signal })).resolves.toEqual(list)
    expect(fetch.mock.calls[0][0]).toBe('/api/whois?addresses=203.0.114.7,2400:4050::1,10.0.0.1')
  })

  it('is disabled for no addresses', () => {
    const q = whoisQuery([])
    expect(q.queryKey).toEqual([...WHOIS_KEY])
    expect(q.enabled).toBe(false)
  })

  it('refuses a body that does not match', async () => {
    stub(json(200, { ...list, items: [{ ...v6, asn: 1.5 }] }))
    const queryFn = whoisQuery(['2400:4050::1']).queryFn as (ctx: { signal: AbortSignal }) => Promise<unknown>
    await expect(queryFn({ signal })).rejects.toBeInstanceOf(ApiError)
  })
})

describe('lookupWhois', () => {
  async function failure(res: Response) {
    stub(res)
    const e = await lookupWhois('203.0.114.7').catch((err: unknown) => err)
    expect(e).toBeInstanceOf(ApiError)
    return e as ApiError
  }

  it('posts the address and returns the item', async () => {
    const item = { ...v4, country_code: 'DE', fetched_at: 1_797_811_200 }
    const fetch = stub(json(200, item))
    await expect(lookupWhois('203.0.114.7')).resolves.toEqual(item)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/whois/lookup')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(init?.body as string)).toEqual({ address: '203.0.114.7' })
  })

  it('surfaces Retry-After on 429', async () => {
    const e = await failure(json(429, { error: 'too many lookups' }, { 'Retry-After': '7' }))
    expect(e.status).toBe(429)
    expect(lookupRetryAfter(e)).toBe(7)
  })

  it('reports no wait for other failures', async () => {
    const disabled = await failure(json(409, { error: 'IP lookups are disabled' }))
    expect(disabled.status).toBe(409)
    expect(disabled.message).toBe('IP lookups are disabled')
    expect(lookupRetryAfter(disabled)).toBeUndefined()

    const invalid = await failure(
      json(422, { error: 'validation failed', fields: { address: 'not attached to any service' } }),
    )
    expect(invalid.fields).toEqual({ address: 'not attached to any service' })
    expect(lookupRetryAfter(invalid)).toBeUndefined()

    expect(lookupRetryAfter(new Error('boom'))).toBeUndefined()
    expect(lookupRetryAfter(null)).toBeUndefined()
  })

  it('a 429 without Retry-After has no wait', async () => {
    expect(lookupRetryAfter(await failure(json(429, { error: 'too many lookups' })))).toBeUndefined()
  })
})

describe('storeLookup', () => {
  it('writes the item into every cached list holding the address, and nothing else', () => {
    const qc = new QueryClient()
    const a = whoisQuery(['203.0.114.7', '2400:4050::1']).queryKey
    const b = whoisQuery(['203.0.114.7']).queryKey
    const c = whoisQuery(['2400:4050::1']).queryKey
    const other = ['servers', 'list']
    qc.setQueryData(a, { ...list, items: [v4, v6] })
    qc.setQueryData(b, { ...list, items: [v4] })
    qc.setQueryData(c, { ...list, items: [v6] })
    qc.setQueryData(other, { items: [v4] })

    const looked = { ...v4, country_code: 'DE', asn: 3320, fetched_at: 1_797_811_200 }
    storeLookup(qc, looked)

    expect(qc.getQueryData<WhoisList>(a)?.items).toEqual([looked, v6])
    expect(qc.getQueryData<WhoisList>(b)?.items).toEqual([looked])
    expect(qc.getQueryData<WhoisList>(b)?.source).toBe('ipwho.is')
    expect(qc.getQueryData(c)).toEqual({ ...list, items: [v6] })
    expect(qc.getQueryData(other)).toEqual({ items: [v4] })
  })

  it('leaves an unloaded list alone', () => {
    const qc = new QueryClient()
    qc.getQueryCache().build(qc, { queryKey: whoisQuery(['203.0.114.7']).queryKey })
    storeLookup(qc, v4)
    expect(qc.getQueryData(whoisQuery(['203.0.114.7']).queryKey)).toBeUndefined()
  })
})
