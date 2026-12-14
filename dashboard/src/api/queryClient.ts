import { QueryClient } from '@tanstack/react-query'
import { ApiError } from './client'

const MAX_RETRIES = 2

/** Query retry policy: up to 2 retries when the server was unreachable (status 0) or failed (5xx); a 4xx or any
 * non-ApiError (a bug) would fail the same way again. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return (error.status === 0 || error.status >= 500) && failureCount < MAX_RETRIES
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      // retryDelay keeps TanStack's default: 1 s doubling per attempt, capped at 30 s.
      queries: { staleTime: 30_000, refetchOnWindowFocus: true, retry: shouldRetry },
      mutations: { retry: false },
    },
  })
}
