import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { POLL_MS, POLLS, refreshAndWait } from './api'
import type { Rates } from './schemas'

const before: Rates = {
  base: 'USD',
  enabled: true,
  source_date: '2026-12-14',
  fetched_at: 100,
  last_error_at: null,
  last_error: null,
  rates: { USD: '1.0000000000' },
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

/** Stubs fetch: the refresh answers `refresh`, each GET of the rates answers the next of `polls` (the last repeats). */
function stub(refresh: Response, polls: Rates[]) {
  let n = 0
  const fn = vi.fn(async (url: string) =>
    url === '/api/rates/refresh' ? refresh : json(200, polls[Math.min(n++, polls.length - 1)]),
  )
  vi.stubGlobal('fetch', fn)
  return fn
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('refreshAndWait', () => {
  it('polls until fetched_at or last_error_at changes', async () => {
    vi.useFakeTimers()
    const failed = { ...before, last_error_at: 200, last_error: 'HTTP 500' }
    const fetch = stub(json(202, { status: 'started' }), [before, failed])
    const result = refreshAndWait(before)
    await vi.advanceTimersByTimeAsync(2 * POLL_MS)
    await expect(result).resolves.toEqual(failed)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('gives up after the last poll when nothing changed', async () => {
    vi.useFakeTimers()
    const fetch = stub(json(202, { status: 'started' }), [before])
    const result = refreshAndWait(before)
    await vi.advanceTimersByTimeAsync(POLLS * POLL_MS)
    await expect(result).resolves.toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(1 + POLLS)
  })

  it('throws the refusal without polling', async () => {
    const fetch = stub(json(429, { error: 'refreshed less than a minute ago' }, { 'Retry-After': '42' }), [before])
    const e = await refreshAndWait(before).catch((err: unknown) => err)
    expect(e).toBeInstanceOf(ApiError)
    expect((e as ApiError).retryAfter).toBe(42)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
