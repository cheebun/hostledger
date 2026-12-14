import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { redirect, type AnyRouter, type ParsedLocation } from '@tanstack/react-router'
import { ApiError, apiFetch, onUnauthorized, setRequestHeaders } from '@/api/client'
import { Session } from '@/api/schemas'

const SESSION_PATH = '/api/auth/session'
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** The signed-in session, or `null` when signed out (401; other errors throw). Never stale and never collected: the
 * CSRF header reads it from the cache, a cached `null` spares the refetch on every navigation while signed out, and a
 * session that ends is noticed by the next 401, which clears the cache. */
export const sessionQuery = queryOptions({
  queryKey: ['session'],
  queryFn: ({ signal }): Promise<Session | null> =>
    apiFetch(SESSION_PATH, Session, { signal }).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 401) return null
      throw e
    }),
  staleTime: Infinity,
  gcTime: Infinity,
})

/** `?redirect=` target after sign-in: a same-origin path, or `/` for anything else. */
export function sanitizeRedirect(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return '/'
  }
  // URL parsing drops tabs and newlines, so `/\t/evil` would become `//evil`.
  if (/[\u0000-\u001f\u007f]/.test(value)) return '/'
  const base = 'http://origin.invalid'
  try {
    if (new URL(value, base).origin !== base) return '/'
  } catch {
    return '/'
  }
  return value
}

type GateContext = {
  context: { queryClient: QueryClient }
  location: Pick<ParsedLocation, 'pathname' | 'searchStr'>
}

/** `beforeLoad` gate of the `/_app` layout: every page in the frame goes through it. */
export async function requireSession({ context, location }: GateContext): Promise<void> {
  if (!(await context.queryClient.ensureQueryData(sessionQuery))) {
    throw redirect({ to: '/login', search: { redirect: location.pathname + location.searchStr } })
  }
}

/** Wires the API client to the session: CSRF header on unsafe methods, and any 401 signs the tab out. */
export function installSessionHooks(queryClient: QueryClient, router: AnyRouter): void {
  setRequestHeaders((method): Record<string, string> => {
    const token = queryClient.getQueryData(sessionQuery.queryKey)?.csrf_token
    return token && UNSAFE_METHODS.has(method) ? { 'X-CSRF-Token': token } : {}
  })
  onUnauthorized((path) => {
    const { pathname, searchStr } = router.state.location
    // The gate handles the session's own 401; on /login a 401 is a wrong password.
    if (path === SESSION_PATH || pathname === '/login') return
    queryClient.clear()
    void router.navigate({ to: '/login', search: { redirect: pathname + searchStr } })
  })
}
