import { z } from '@/lib/zod'
import { strings } from '@/strings'
import type { Server } from './schemas'

const S = strings.servers
const C = S.columns

/** Column widths in px: the resize handle's range, and the clamp for stored widths. */
export const MIN_WIDTH = 48
export const MAX_WIDTH = 960

/** Every list column in its fixed order (the table's and the chooser's), with its default width in px. */
export const COLUMNS = [
  { id: 'hostname', label: C.hostname, width: 240, defaultVisible: true },
  { id: 'provider', label: C.provider, width: 140, defaultVisible: true },
  { id: 'location', label: C.location, width: 140, defaultVisible: true },
  { id: 'price', label: C.price, width: 150, defaultVisible: true },
  { id: 'next_due', label: C.next_due, width: 120, defaultVisible: true },
  { id: 'labels', label: C.labels, width: 160, defaultVisible: true },
  { id: 'flags', label: C.flags, width: 170, defaultVisible: true },
  { id: 'plan', label: C.plan, width: 140, defaultVisible: false },
  { id: 'os', label: C.os, width: 130, defaultVisible: false },
  { id: 'virt', label: C.virt, width: 130, defaultVisible: false },
  { id: 'cpu', label: C.cpu, width: 80, defaultVisible: false },
  { id: 'ram', label: C.ram, width: 90, defaultVisible: false },
  { id: 'disk', label: C.disk, width: 110, defaultVisible: false },
  { id: 'bandwidth', label: C.bandwidth, width: 110, defaultVisible: false },
  { id: 'port', label: C.port, width: 100, defaultVisible: false },
  { id: 'network', label: C.network, width: 130, defaultVisible: false },
  { id: 'ips', label: C.ips, width: 180, defaultVisible: false },
  { id: 'yearly', label: C.yearly, width: 120, defaultVisible: false },
  { id: 'discount', label: C.discount, width: 100, defaultVisible: false },
  { id: 'initial_price', label: C.initial_price, width: 130, defaultVisible: false },
  { id: 'owned_since', label: C.owned_since, width: 120, defaultVisible: false },
  { id: 'transferrable', label: C.transferrable, width: 110, defaultVisible: false },
] as const
export type Column = (typeof COLUMNS)[number]
export type ColumnId = Column['id']

export const COLUMN_IDS: readonly ColumnId[] = COLUMNS.map((c) => c.id)
export const DEFAULT_VISIBLE: readonly ColumnId[] = COLUMNS.filter((c) => c.defaultVisible).map((c) => c.id)

type SortKey = string | number | null

/** The value each scalar column sorts by; `null` sorts last. Labels, IPs and flags have none (spec decision 14). */
const SORT_KEYS = {
  hostname(s) { return s.hostname },
  provider(s) { return s.provider?.name ?? null },
  location(s) { return s.location?.name ?? null },
  // Null for one_time and for a missing rate, so both sort last.
  price(s) { return s.monthly_cents },
  next_due(s) { return s.next_due_date },
  plan(s) { return s.plan },
  os(s) { return s.os?.name ?? null },
  virt(s) { return S.virts[s.virt] },
  cpu(s) { return s.cpu_cores },
  ram(s) { return s.ram_mb },
  disk(s) { return s.disks.length ? s.disks.reduce((sum, d) => sum + d.size_mb, 0) : null },
  // Null bandwidth means unlimited: the most, not unknown.
  bandwidth(s) { return s.bandwidth_mb ?? Infinity },
  port(s) { return s.port_speed_mbps },
  network(s) { return s.network_type && S.networkTypes[s.network_type] },
  yearly(s) { return s.yearly_cents },
  discount(s) { return s.discount?.off_percent ?? null },
  // Amounts in different currencies don't compare: group by currency, then the numeric collation orders the cents.
  initial_price(s) { return s.initial_price_cents === null ? null : `${s.initial_currency} ${s.initial_price_cents}` },
  owned_since(s) { return s.owned_since },
} satisfies Partial<Record<ColumnId, (s: Server) => SortKey>>

export type SortableColumnId = keyof typeof SORT_KEYS
export type SortDir = 'asc' | 'desc'

export function isSortable(id: ColumnId): id is SortableColumnId {
  return id in SORT_KEYS
}

// Case-insensitive, and "web2" before "web10".
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

function compareKeys(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0
  return collator.compare(String(a), String(b))
}

/** Comparator for `column` in `dir`: empty values last either way; ties by hostname, then id, ascending. */
export function compare(column: SortableColumnId, dir: SortDir) {
  const key: (s: Server) => SortKey = SORT_KEYS[column]
  const sign = dir === 'asc' ? 1 : -1
  return function byColumn(a: Server, b: Server): number {
    const ka = key(a)
    const kb = key(b)
    if (ka !== null && kb !== null) {
      const order = compareKeys(ka, kb)
      if (order !== 0) return sign * order
    } else if (ka !== kb) {
      return ka === null ? 1 : -1
    }
    return collator.compare(a.hostname, b.hostname) || a.id - b.id
  }
}

/** The hostname up to its first dot; IP literals and names without a dot stay as they are. */
export function shortHostname(hostname: string): string {
  if (hostname.includes(':') || /^[\d.]+$/.test(hostname)) return hostname
  const dot = hostname.indexOf('.')
  return dot > 0 ? hostname.slice(0, dot) : hostname
}

/** Case-insensitive substring search over hostname, plan, provider, location, OS, labels and IPs. */
export function matches(s: Server, q: string): boolean {
  const needle = q.trim().toLowerCase()
  if (!needle) return true
  const fields = [s.hostname, s.plan, s.provider?.name, s.location?.name, s.os?.name, ...s.labels.map((l) => l.name), ...s.ips]
  return fields.some((f) => f?.toLowerCase().includes(needle))
}

export const STATUSES = ['all', 'active', 'inactive'] as const
export type Status = (typeof STATUSES)[number]

export function inTab(s: Server, status: Status): boolean {
  return status === 'all' || s.active === (status === 'active')
}

/** Rows per tab for the search `q`: each tab counts the rows it would show (spec decision 15). */
export function tabCounts(servers: readonly Server[], q: string): Record<Status, number> {
  const found = servers.filter((s) => matches(s, q))
  return {
    all: found.length,
    active: found.filter((s) => inTab(s, 'active')).length,
    inactive: found.filter((s) => inTab(s, 'inactive')).length,
  }
}

/**
 * `?status=&q=&sort=&dir=` of `/servers`; each field falls back to its default on anything invalid, and `dir` without a
 * valid `sort` does too, so it leaves the URL. `.default()` makes each one optional for links and navigation.
 */
export const ListSearch = z
  .object({
    status: z.enum(STATUSES).default('active').catch('active'),
    q: z.union([z.string(), z.number(), z.boolean()]).transform(String).default('').catch(''),
    sort: z.enum(Object.keys(SORT_KEYS) as [SortableColumnId, ...SortableColumnId[]]).optional().catch(undefined),
    dir: z.enum(['asc', 'desc']).default('asc').catch('asc'),
  })
  .transform((search) => (search.sort ? search : { ...search, dir: 'asc' as const }))
export type ListSearch = z.infer<typeof ListSearch>
