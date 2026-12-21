import { createListLogic, type ListColumn, type SortKey } from '@/components/list/list'
import { createListPrefs, NO_EXTRA, type ColumnPrefs } from '@/components/list/listPrefs'
import { z } from '@/lib/zod'
import { strings } from '@/strings'
import type { Misc } from './schemas'

export { inTab, MAX_WIDTH, MIN_WIDTH, STATUSES, type SortDir, type Status } from '@/components/list/list'

const C = strings.misc.columns

/** Every list column in its fixed order (the table's and the chooser's), with its default width in px. */
export const COLUMNS = [
  { id: 'name', label: C.name, width: 240, defaultVisible: true },
  { id: 'provider', label: C.provider, width: 140, defaultVisible: true },
  { id: 'price', label: C.price, width: 150, defaultVisible: true },
  { id: 'next_due', label: C.next_due, width: 120, defaultVisible: true },
  { id: 'labels', label: C.labels, width: 160, defaultVisible: true },
  { id: 'flags', label: C.flags, width: 150, defaultVisible: true },
  { id: 'ips', label: C.ips, width: 180, defaultVisible: false },
  { id: 'yearly', label: C.yearly, width: 120, defaultVisible: false },
  { id: 'discount', label: C.discount, width: 100, defaultVisible: false },
  { id: 'owned_since', label: C.owned_since, width: 120, defaultVisible: false },
] as const satisfies readonly ListColumn[]
export type Column = (typeof COLUMNS)[number]
export type ColumnId = Column['id']

/** The value each scalar column sorts by; `null` sorts last. Labels, flags and IPs have none (spec decision 17). */
const SORT_KEYS = {
  name(m) { return m.name },
  // No provider sorts last.
  provider(m) { return m.provider?.name ?? null },
  // Null for one_time and for a missing rate, so both sort last.
  price(m) { return m.monthly_cents },
  next_due(m) { return m.next_due_date },
  yearly(m) { return m.yearly_cents },
  discount(m) { return m.discount?.off_percent ?? null },
  owned_since(m) { return m.owned_since },
} satisfies Partial<Record<ColumnId, (m: Misc) => SortKey>>

export const { COLUMN_IDS, DEFAULT_VISIBLE, isSortable, compare, matches, tabCounts, ListSearch } = createListLogic({
  columns: COLUMNS,
  sortKeys: SORT_KEYS,
  name(m) { return m.name },
  // Name, provider, labels and IPs; not the notes. The "None" shown for no provider is display-only.
  fields(m) { return [m.name, m.provider?.name, ...m.labels.map((l) => l.name), ...m.ips] },
})
export type SortableColumnId = keyof typeof SORT_KEYS
export type ListSearch = z.infer<typeof ListSearch>

export const LIST_PREFS_KEY = 'hostledger:misc-list'

export type ListPrefs = ColumnPrefs<ColumnId>

export const { useListPrefs, parseListPrefs, DEFAULT_LIST_PREFS } = createListPrefs({
  key: LIST_PREFS_KEY,
  columnIds: COLUMN_IDS,
  defaultVisible: DEFAULT_VISIBLE,
  alwaysOn: 'name',
  extra: NO_EXTRA,
})
