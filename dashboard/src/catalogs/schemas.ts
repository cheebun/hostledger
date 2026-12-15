import { z } from '@/lib/zod'

/** `GET /api/catalogs`: entry count per kind. */
export const CatalogCounts = z.object({
  providers: z.number().int(),
  locations: z.number().int(),
  os: z.number().int(),
  labels: z.number().int(),
})

/** One entry of `GET /api/catalogs/{kind}`, and the body of POST / PATCH. */
export const CatalogEntry = z.object({ id: z.number().int(), name: z.string(), used: z.number().int() })
export type CatalogEntry = z.infer<typeof CatalogEntry>

export const CatalogList = z.array(CatalogEntry)

/** `409` body of a DELETE refused because the entry is still used. */
export const InUse = z.object({ used: z.number().int() })
