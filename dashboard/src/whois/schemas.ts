import { z } from '@/lib/zod'

const int = z.number().int()
const text = z.string().nullable()

/** One address of `GET /api/whois`, and the `200` body of `POST /api/whois/lookup`. Times in Unix seconds. */
export const WhoisItem = z.object({
  /** Canonical, as stored on the service. */
  address: z.string(),
  /** False: never sent to the source; the data fields stay null. */
  public: z.boolean(),
  country: text,
  /** Two upper-case letters. */
  country_code: text,
  region: text,
  city: text,
  /** `2516`, shown as "AS2516". */
  asn: int.nullable(),
  org: text,
  isp: text,
  /** The last successful lookup. */
  fetched_at: int.nullable(),
  last_error_at: int.nullable(),
  last_error: text,
})
export type WhoisItem = z.infer<typeof WhoisItem>

/** `GET /api/whois?addresses=…`: one item per distinct address, in request order. */
export const WhoisList = z.object({
  /** False: lookups are switched off on this server (`POST` answers 409); stored results are still returned. */
  enabled: z.boolean(),
  /** The source's host name ("ipwho.is"), null when disabled. */
  source: z.string().nullable(),
  items: z.array(WhoisItem),
})
export type WhoisList = z.infer<typeof WhoisList>
