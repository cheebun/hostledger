import { describe, expect, it, vi } from 'vitest'
import { ApiError } from './client'
import { createQueryClient, shouldRetry } from './queryClient'

describe('query client', () => {
  it('uses the shell defaults', () => {
    const { queries, mutations } = createQueryClient().getDefaultOptions()
    expect(queries?.staleTime).toBe(30_000)
    expect(queries?.refetchOnWindowFocus).toBe(true)
    expect(mutations?.retry).toBe(false)
  })

  it.each([
    ['4xx ApiError', new ApiError(404, 'not found'), 1],
    ['422 ApiError', new ApiError(422, 'validation failed'), 1],
    ['5xx ApiError', new ApiError(503, 'HTTP 503'), 3],
    ['status 0 ApiError', new ApiError(0, 'cannot reach server'), 3],
    ['non-ApiError', new Error('bug'), 1],
  ])('a query failing with a %s is tried %i time(s)', async (_name, error, calls) => {
    const queryFn = vi.fn(async () => {
      throw error
    })
    const client = createQueryClient()
    await expect(client.fetchQuery({ queryKey: ['x'], queryFn, retryDelay: 0 })).rejects.toBe(error)
    expect(queryFn).toHaveBeenCalledTimes(calls)
  })

  it('never retries a mutation', async () => {
    const mutationFn = vi.fn(async () => {
      throw new ApiError(503, 'HTTP 503')
    })
    const client = createQueryClient()
    const mutation = client.getMutationCache().build(client, { mutationFn, retryDelay: 0 })
    await expect(mutation.execute(undefined)).rejects.toThrow('HTTP 503')
    expect(mutationFn).toHaveBeenCalledOnce()
  })

  it('stops after the second retry', () => {
    const error = new ApiError(500, 'internal server error')
    expect([0, 1, 2].map((n) => shouldRetry(n, error))).toEqual([true, true, false])
  })
})
