import { createListLogic, type ListColumn, type SortKey } from '@/components/list/list'
import { createListPrefs, NO_EXTRA, type ColumnPrefs } from '@/components/list/listPrefs'
import { z } from '@/lib/zod'
import { strings } from '@/strings'
import type { Domain } from './schemas'

export { inTab, MAX_WIDTH, MIN_WIDTH, STATUSES, type SortDir, type Status } from '@/components/list/list'

const C = strings.domains.columns

/** Every list column in its fixed order (the table's and the chooser's), with its default width in px. */
export const COLUMNS = [
  { id: 'name', label: C.name, width: 260, defaultVisible: true },
  { id: 'registrar', label: C.registrar, width: 140, defaultVisible: true },
  { id: 'price', label: C.price, width: 150, defaultVisible: true },
  { id: 'expires', label: C.expires, width: 120, defaultVisible: true },
  { id: 'labels', label: C.labels, width: 160, defaultVisible: true },
  { id: 'flags', label: C.flags, width: 150, defaultVisible: true },
  { id: 'suffix', label: C.suffix, width: 100, defaultVisible: false },
  { id: 'nameservers', label: C.nameservers, width: 220, defaultVisible: false },
  { id: 'ips', label: C.ips, width: 180, defaultVisible: false },
  { id: 'yearly', label: C.yearly, width: 120, defaultVisible: false },
  { id: 'discount', label: C.discount, width: 100, defaultVisible: false },
  { id: 'owned_since', label: C.owned_since, width: 120, defaultVisible: false },
] as const satisfies readonly ListColumn[]
export type Column = (typeof COLUMNS)[number]
export type ColumnId = Column['id']

/** The value each scalar column sorts by; `null` sorts last. Labels, flags, Nameservers and IPs have none (spec
 * decision 17). */
const SORT_KEYS = {
  name(d) { return d.name },
  registrar(d) { return d.registrar.name },
  // Null for one_time and for a missing rate, so both sort last.
  price(d) { return d.monthly_cents },
  expires(d) { return d.next_due_date },
  // Equal suffixes fall to the name tie-break, so this is suffix, then name.
  suffix(d) { return d.suffix },
  yearly(d) { return d.yearly_cents },
  discount(d) { return d.discount?.off_percent ?? null },
  owned_since(d) { return d.owned_since },
} satisfies Partial<Record<ColumnId, (d: Domain) => SortKey>>

export const { COLUMN_IDS, DEFAULT_VISIBLE, isSortable, compare, matches, tabCounts, ListSearch } = createListLogic({
  columns: COLUMNS,
  sortKeys: SORT_KEYS,
  name(d) { return d.name },
  // Name, registrar, nameservers, labels and IPs; not the notes.
  fields(d) { return [d.name, d.registrar.name, d.ns1, d.ns2, d.ns3, ...d.labels.map((l) => l.name), ...d.ips] },
})
export type SortableColumnId = keyof typeof SORT_KEYS
export type ListSearch = z.infer<typeof ListSearch>

export const LIST_PREFS_KEY = 'hostledger:domains-list'

export type ListPrefs = ColumnPrefs<ColumnId>

export const { useListPrefs, parseListPrefs, DEFAULT_LIST_PREFS } = createListPrefs({
  key: LIST_PREFS_KEY,
  columnIds: COLUMN_IDS,
  defaultVisible: DEFAULT_VISIBLE,
  alwaysOn: 'name',
  extra: NO_EXTRA,
})
