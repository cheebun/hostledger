import { createListLogic, type ListColumn, type SortKey } from '@/components/list/list'
import { z } from '@/lib/zod'
import { strings } from '@/strings'
import type { Server } from './schemas'

export { inTab, MAX_WIDTH, MIN_WIDTH, STATUSES, type SortDir, type Status } from '@/components/list/list'

const S = strings.servers
const C = S.columns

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
] as const satisfies readonly ListColumn[]
export type Column = (typeof COLUMNS)[number]
export type ColumnId = Column['id']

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

export const { COLUMN_IDS, DEFAULT_VISIBLE, isSortable, compare, matches, tabCounts, ListSearch } = createListLogic({
  columns: COLUMNS,
  sortKeys: SORT_KEYS,
  name(s) { return s.hostname },
  // Hostname, plan, provider, location, OS, labels and IPs.
  fields(s) { return [s.hostname, s.plan, s.provider?.name, s.location?.name, s.os?.name, ...s.labels.map((l) => l.name), ...s.ips] },
})
export type SortableColumnId = keyof typeof SORT_KEYS
export type ListSearch = z.infer<typeof ListSearch>

/** The hostname up to its first dot; IP literals and names without a dot stay as they are. */
export function shortHostname(hostname: string): string {
  if (hostname.includes(':') || /^[\d.]+$/.test(hostname)) return hostname
  const dot = hostname.indexOf('.')
  return dot > 0 ? hostname.slice(0, dot) : hostname
}
