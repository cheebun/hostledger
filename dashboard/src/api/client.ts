import type { z } from '@/lib/zod'
import { strings } from '@/strings'
import { ErrorEnvelope } from './schemas'

const TIMEOUT_MS = 15_000

/** A failed `/api` call. `status` 0: no usable response (network, timeout, body not matching the schema). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fields?: Record<string, string>,
    /** Seconds from a 429's `Retry-After` header, when it is a whole number. */
    readonly retryAfter?: number,
    /** The parsed JSON error body, for endpoints that send more than the envelope (e.g. a 409's `used`). */
    readonly body?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export type ApiInit = Omit<RequestInit, 'body'> & {
  body?: BodyInit | null
  /** Serialized as the JSON body, with `Content-Type: application/json`. */
  json?: unknown
}

let requestHeaders: (method: string) => Record<string, string> = () => ({})
let unauthorized: (path: string) => void = () => {}

/** Extra headers on every request, given its upper-case method (auth: the CSRF header). */
export function setRequestHeaders(fn: (method: string) => Record<string, string>): void {
  requestHeaders = fn
}

/** Called with the request path on every 401 before its `ApiError` is thrown (auth: drop the session). */
export function onUnauthorized(fn: (path: string) => void): void {
  unauthorized = fn
}

/** Same-origin `/api` request whose 2xx body must match `schema`; 204 resolves to `undefined`. */
export async function apiFetch<T>(path: string, schema: z.ZodType<T>, init: ApiInit = {}): Promise<T> {
  return (await apiRequest(path, schema, init)).data
}

/** `apiFetch` that also returns the 2xx status, for endpoints where it carries meaning (201 vs 200). */
export async function apiRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  init: ApiInit = {},
): Promise<{ status: number; data: T }> {
  // A single leading slash followed by `api/` can only resolve to this origin.
  if (!path.startsWith('/api/')) throw new TypeError(`apiFetch: not an /api/ path: ${path}`)

  const { json, signal: callerSignal, ...rest } = init
  const headers = new Headers(rest.headers)
  if (!headers.has('Accept')) headers.set('Accept', 'application/json')
  for (const [name, value] of Object.entries(requestHeaders((rest.method ?? 'GET').toUpperCase()))) headers.set(name, value)
  if (json !== undefined) headers.set('Content-Type', 'application/json')

  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  // Caller abort → its AbortError as is (the caller wanted it); our timeout or a network failure → ApiError.
  const failure = (e: unknown) => {
    if (callerSignal?.aborted) return e
    return new ApiError(0, timeout.aborted ? strings.api.timedOut : strings.api.cannotReach)
  }

  let res: Response
  try {
    res = await fetch(path, {
      ...rest,
      headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
      credentials: 'same-origin',
      signal: callerSignal ? AbortSignal.any([timeout, callerSignal]) : timeout,
    })
  } catch (e) {
    throw failure(e)
  }

  if (!res.ok) {
    if (res.status === 401) unauthorized(path)
    const retryHeader = res.headers.get('Retry-After') ?? ''
    // The HTTP-date form is ignored; the core sends seconds.
    const retryAfter = /^\d+$/.test(retryHeader) ? Number(retryHeader) : undefined
    const body: unknown = await res.json().catch(() => undefined)
    const envelope = ErrorEnvelope.safeParse(body)
    if (envelope.success) throw new ApiError(res.status, envelope.data.error, envelope.data.fields, retryAfter, body)
    throw new ApiError(res.status, strings.api.httpStatus(res.status), undefined, retryAfter)
  }
  if (res.status === 204) return { status: 204, data: undefined as T }

  let body: unknown
  try {
    body = await res.json()
  } catch (e) {
    if (callerSignal?.aborted || timeout.aborted) throw failure(e)
    throw new ApiError(0, strings.api.unexpected)
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    console.error(`apiFetch ${path}: response does not match the schema`, parsed.error.issues)
    throw new ApiError(0, strings.api.unexpected)
  }
  return { status: res.status, data: parsed.data }
}
