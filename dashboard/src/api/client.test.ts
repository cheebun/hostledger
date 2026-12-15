import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from '@/lib/zod'
import { ApiError, apiFetch, apiRequest, onUnauthorized, setRequestHeaders } from './client'
import { Version } from './schemas'

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** Stubs global fetch with `impl` and returns the mock. */
function stubFetch(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl)
  vi.stubGlobal('fetch', fn)
  return fn
}

/** A fetch that never answers and rejects with the signal's reason once aborted, like the real one. */
const hangingFetch = () =>
  stubFetch(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      }),
  )

async function apiErrorOf(promise: Promise<unknown>): Promise<ApiError> {
  const e = await promise.then(
    () => undefined,
    (err: unknown) => err,
  )
  expect(e).toBeInstanceOf(ApiError)
  return e as ApiError
}

const version = { name: 'hostledger-core', version: '0.1.0' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setRequestHeaders(() => ({}))
  onUnauthorized(() => {})
})

describe('apiFetch', () => {
  it('returns the validated body and sends same-origin JSON requests', async () => {
    const fetch = stubFetch(async () => jsonResponse(200, version))
    await expect(apiFetch('/api/version', Version)).resolves.toEqual(version)

    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/version')
    expect(init.credentials).toBe('same-origin')
    expect(new Headers(init.headers).get('Accept')).toBe('application/json')
  })

  it.each(['https://evil.example/api/x', '//evil.example/api/x', 'api/x', '/apix', '/healthz', ''])(
    'rejects %j without sending a request',
    async (path) => {
      const fetch = stubFetch(async () => jsonResponse(200, version))
      await expect(apiFetch(path, Version)).rejects.toThrow(TypeError)
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  it('serializes the json option and sets Content-Type', async () => {
    const fetch = stubFetch(async () => jsonResponse(201, { id: 1 }))
    await apiFetch('/api/things', z.object({ id: z.number() }), { method: 'POST', json: { name: 'a' } })
    const [, init] = fetch.mock.calls[0]
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"name":"a"}')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
  })

  it('applies the request-header hook', async () => {
    const fetch = stubFetch(async () => jsonResponse(200, version))
    const hook = vi.fn(() => ({ 'X-CSRF-Token': 'tok' }))
    setRequestHeaders(hook)
    await apiFetch('/api/version', Version)
    await apiFetch('/api/things', z.unknown(), { method: 'post', json: {} })
    expect(new Headers(fetch.mock.calls[0][1].headers).get('X-CSRF-Token')).toBe('tok')
    expect(hook.mock.calls).toEqual([['GET'], ['POST']])
  })

  it('resolves 204 to undefined without parsing', async () => {
    stubFetch(async () => new Response(null, { status: 204 }))
    await expect(apiFetch('/api/things/1', Version, { method: 'DELETE' })).resolves.toBeUndefined()
  })

  it('parses the 404 envelope', async () => {
    stubFetch(async () => jsonResponse(404, { error: 'not found' }))
    const e = await apiErrorOf(apiFetch('/api/things/9', Version))
    expect([e.status, e.message, e.fields]).toEqual([404, 'not found', undefined])
  })

  it('keeps the whole error body and reports the 2xx status', async () => {
    stubFetch(async () => jsonResponse(409, { error: 'in use', used: 3 }))
    const e = await apiErrorOf(apiFetch('/api/things/9', Version, { method: 'DELETE' }))
    expect([e.status, e.message, e.body]).toEqual([409, 'in use', { error: 'in use', used: 3 }])

    stubFetch(async () => jsonResponse(201, version))
    await expect(apiRequest('/api/version', Version)).resolves.toEqual({ status: 201, data: version })
  })

  it('parses 422 fields', async () => {
    const fields = { name: 'required', price: 'must be positive' }
    stubFetch(async () => jsonResponse(422, { error: 'validation failed', fields }))
    const e = await apiErrorOf(apiFetch('/api/things', Version, { method: 'POST', json: {} }))
    expect([e.status, e.message, e.fields]).toEqual([422, 'validation failed', fields])
  })

  it.each([
    ['a non-JSON body', () => new Response('<h1>Bad Gateway</h1>', { status: 502 })],
    ['JSON that is not the envelope', () => jsonResponse(500, { message: 'nope' })],
  ])('falls back to "HTTP <status>" on %s', async (_name, response) => {
    stubFetch(async () => response())
    const e = await apiErrorOf(apiFetch('/api/version', Version))
    expect([e.status, e.message]).toEqual([response().status, `HTTP ${response().status}`])
  })

  it('calls the unauthorized hook on 401 and still throws', async () => {
    stubFetch(async () => jsonResponse(401, { error: 'unauthorized' }))
    const hook = vi.fn()
    onUnauthorized(hook)
    const e = await apiErrorOf(apiFetch('/api/version', Version))
    expect(e.status).toBe(401)
    expect(hook).toHaveBeenCalledExactlyOnceWith('/api/version')
  })

  it.each([
    ['30', 30],
    ['0', 0],
    ['Wed, 21 Oct 2026 07:28:00 GMT', undefined],
    ['-1', undefined],
    [null, undefined],
  ])('reads Retry-After %j as %j', async (header, retryAfter) => {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    if (header !== null) headers.set('Retry-After', header)
    stubFetch(async () => new Response(JSON.stringify({ error: 'too many attempts' }), { status: 429, headers }))
    const e = await apiErrorOf(apiFetch('/api/auth/login', Version, { method: 'POST', json: {} }))
    expect([e.status, e.message, e.retryAfter]).toEqual([429, 'too many attempts', retryAfter])
  })

  it('does not call the unauthorized hook on other errors', async () => {
    stubFetch(async () => jsonResponse(403, { error: 'forbidden' }))
    const hook = vi.fn()
    onUnauthorized(hook)
    await apiErrorOf(apiFetch('/api/version', Version))
    expect(hook).not.toHaveBeenCalled()
  })

  it.each([
    ['a schema mismatch', () => jsonResponse(200, { name: 'something-else', version: '1' })],
    ['an unparseable 2xx body', () => new Response('not json', { status: 200 })],
  ])('reports %s as status 0 "unexpected response"', async (_name, response) => {
    stubFetch(async () => response())
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const e = await apiErrorOf(apiFetch('/api/version', Version))
    expect([e.status, e.message]).toEqual([0, 'unexpected response'])
    if (_name === 'a schema mismatch') expect(log).toHaveBeenCalledOnce()
  })

  it('reports a network failure as "cannot reach server"', async () => {
    stubFetch(async () => {
      throw new TypeError('fetch failed')
    })
    const e = await apiErrorOf(apiFetch('/api/version', Version))
    expect([e.status, e.message]).toEqual([0, 'cannot reach server'])
  })

  it('times out after 15 s as "request timed out"', async () => {
    const timer = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
    hangingFetch()
    const pending = apiErrorOf(apiFetch('/api/version', Version, { signal: new AbortController().signal }))
    timer.abort(new DOMException('signal timed out', 'TimeoutError'))
    const e = await pending
    expect(timeout).toHaveBeenCalledWith(15_000)
    expect([e.status, e.message]).toEqual([0, 'request timed out'])
  })

  it('rethrows the caller abort as is', async () => {
    hangingFetch()
    const caller = new AbortController()
    const pending = apiFetch('/api/version', Version, { signal: caller.signal })
    caller.abort()
    const e = await pending.catch((err: unknown) => err)
    expect(e).not.toBeInstanceOf(ApiError)
    expect((e as DOMException).name).toBe('AbortError')
  })
})
