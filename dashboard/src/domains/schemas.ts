import { TERMS } from '@/lib/money'
import { z } from '@/lib/zod'

const int = z.number().int()
const Ref = z.object({ id: int, name: z.string() })

/** `GET /api/domains/{id}`, and the body of `POST` / `PUT`. Amounts in cents; `next_due_date` is the expiry. */
export const Domain = z.object({
  id: int,
  /** Lower-case, no trailing dot. */
  name: z.string(),
  /** Read-only: everything after the first label. */
  suffix: z.string(),
  registrar: Ref,
  ns1: z.string().nullable(),
  ns2: z.string().nullable(),
  ns3: z.string().nullable(),
  price_cents: int,
  currency: z.string(),
  term: z.enum(TERMS),
  next_due_date: z.string().nullable(),
  auto_renew: z.boolean(),
  original_price_cents: int.nullable(),
  original_currency: z.string().nullable(),
  original_term: z.enum(TERMS).nullable(),
  active: z.boolean(),
  owned_since: z.string().nullable(),
  labels: z.array(Ref),
  ips: z.array(z.string()),
  notes: z.string(),
  created_at: int,
  updated_at: int,
  display_currency: z.string(),
  monthly_cents: int.nullable(),
  yearly_cents: int.nullable(),
  discount: z
    .object({
      ratio_bp: int,
      off_percent: int,
      savings_cents: int,
      savings: z.enum(['yearly', 'one_time']),
    })
    .nullable(),
})
export type Domain = z.infer<typeof Domain>

/** `GET /api/domains`. */
export const DomainList = z.object({ items: z.array(Domain), total: int })
export type DomainList = z.infer<typeof DomainList>
