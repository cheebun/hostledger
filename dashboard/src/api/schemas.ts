import { z } from '@/lib/zod'

/** Body of every non-2xx `/api` response; `fields` (field → message) only on 422. */
export const ErrorEnvelope = z.object({
  error: z.string(),
  fields: z.record(z.string(), z.string()).optional(),
})

/** `GET /api/version`. */
export const Version = z.object({ name: z.literal('hostledger-core'), version: z.string() })

/** `GET /api/auth/session` and `POST /api/auth/login`. */
export const Session = z.object({ email: z.string(), csrf_token: z.string() })
export type Session = z.infer<typeof Session>
