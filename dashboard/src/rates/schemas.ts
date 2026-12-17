import { z } from '@/lib/zod'

/** `GET /api/rates`: fetch metadata (Unix seconds) and each currency's units per 1 USD as a 10-place decimal string. */
export const Rates = z.object({
  base: z.literal('USD'),
  /** False when the server has no rate source configured; a refresh then answers 409. */
  enabled: z.boolean(),
  source_date: z.string().nullable(),
  fetched_at: z.number().int().nullable(),
  last_error_at: z.number().int().nullable(),
  last_error: z.string().nullable(),
  rates: z.record(z.string(), z.string().regex(/^\d+\.\d+$/)),
})
export type Rates = z.infer<typeof Rates>

/** `202` body of `POST /api/rates/refresh`. */
export const RefreshStarted = z.object({ status: z.literal('started') })

/** `GET /api/currencies`: ISO 4217 codes. */
export const Currencies = z.array(z.string().regex(/^[A-Z]{3}$/))
