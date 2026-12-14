import { isRedirect } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { createQueryClient } from '@/api/queryClient'
import { requireSession, sanitizeRedirect, sessionQuery } from './gate'

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => vi.unstubAllGlobals())

describe('sanitizeRedirect', () => {
  it.each([
    '//x',
    '/\\x',
    'https://x',
    'javascript:alert(1)',
    '',
    undefined,
    42,
    'servers',
    '/\t/evil',
    '/\n/evil',
    '/x\u0000',
  ])('%j → /', (value) => {
    expect(sanitizeRedirect(value)).toBe('/')
  })

  it.each(['/', '/servers', '/servers?q=1', '/domains#top'])('keeps %j', (value) => {
    expect(sanitizeRedirect(value)).toBe(value)
  })
})

describe('requireSession', () => {
  const location = { pathname: '/servers', searchStr: '?q=1' }

  it('passes and caches the session on 200', async () => {
    const session = { email: 'a@example.test', csrf_token: 'tok' }
    const fetch = vi.fn(async () => jsonResponse(200, session))
    vi.stubGlobal('fetch', fetch)
    const queryClient = createQueryClient()
    await expect(requireSession({ context: { queryClient }, location })).resolves.toBeUndefined()
    await requireSession({ context: { queryClient }, location })
    expect(queryClient.getQueryData(sessionQuery.queryKey)).toEqual(session)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('redirects to /login with the current path on 401', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse(401, { error: 'unauthorized' }))
    const e = await requireSession({ context: { queryClient: createQueryClient() }, location }).catch((err) => err)
    expect(isRedirect(e)).toBe(true)
    expect(e.options).toMatchObject({ to: '/login', search: { redirect: '/servers?q=1' } })
  })

  it('caches the signed-out 401 as null, so the next navigation does not refetch it', async () => {
    const fetch = vi.fn(async () => jsonResponse(401, { error: 'unauthorized' }))
    vi.stubGlobal('fetch', fetch)
    const queryClient = createQueryClient()
    await expect(queryClient.fetchQuery(sessionQuery)).resolves.toBeNull()
    const e = await requireSession({ context: { queryClient }, location }).catch((err) => err)
    expect(isRedirect(e)).toBe(true)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('rethrows other errors', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse(403, { error: 'forbidden' }))
    const e = await requireSession({ context: { queryClient: createQueryClient() }, location }).catch((err) => err)
    expect(e).toBeInstanceOf(ApiError)
    expect(e.status).toBe(403)
  })
})
