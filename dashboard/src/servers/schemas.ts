import { TERMS } from '@/lib/money'
import { z } from '@/lib/zod'

/** Wire values (SPEC-servers "Data"); the core refuses anything else. */
export const VIRT = ['kvm', 'openvz', 'dedicated', 'lxc', 'semi_dedicated', 'vmware', 'nat'] as const
export const NETWORK_TYPES = ['ipv4', 'ipv6', 'dual', 'ipv4_nat', 'ipv4_nat_ipv6'] as const
export const MEDIA = ['ssd', 'hdd', 'nvme'] as const
export type Virt = (typeof VIRT)[number]
export type NetworkType = (typeof NETWORK_TYPES)[number]
export type Media = (typeof MEDIA)[number]

const int = z.number().int()
const Ref = z.object({ id: int, name: z.string() })

/** `GET /api/servers/{id}`, and the body of `POST` / `PUT`. Amounts in cents; sizes in MB. */
export const Server = z.object({
  id: int,
  hostname: z.string(),
  plan: z.string().nullable(),
  provider: Ref.nullable(),
  location: Ref.nullable(),
  os: Ref.nullable(),
  virt: z.enum(VIRT),
  cpu_cores: int.nullable(),
  cpu_model: z.string().nullable(),
  ram_mb: int.nullable(),
  disks: z.array(z.object({ size_mb: int, media: z.enum(MEDIA) })),
  bandwidth_mb: int.nullable(),
  port_speed_mbps: int.nullable(),
  network_type: z.enum(NETWORK_TYPES).nullable(),
  price_cents: int,
  currency: z.string(),
  term: z.enum(TERMS),
  next_due_date: z.string().nullable(),
  auto_renew: z.boolean(),
  original_price_cents: int.nullable(),
  original_currency: z.string().nullable(),
  original_term: z.enum(TERMS).nullable(),
  initial_price_cents: int.nullable(),
  initial_currency: z.string().nullable(),
  promo: z.boolean(),
  flash: z.boolean(),
  keep: z.boolean(),
  active: z.boolean(),
  transferrable: z.boolean(),
  owned_since: z.string().nullable(),
  show_public: z.boolean(),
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
  initial_change_bp: int.nullable(),
})
export type Server = z.infer<typeof Server>

/** `GET /api/servers`. */
export const ServerList = z.object({ items: z.array(Server), total: int })
export type ServerList = z.infer<typeof ServerList>

/** `GET /api/servers/stats`: counts, and the active recurring servers' sums in `currency` (the display currency);
 * `not_converted` counts those a missing rate leaves out of the sums. */
export const ServerStats = z.object({
  total: int,
  active: int,
  keep: int,
  monthly_cents: int,
  yearly_cents: int,
  currency: z.string(),
  not_converted: int,
})
export type ServerStats = z.infer<typeof ServerStats>
