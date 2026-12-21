import { z } from '@/lib/zod'

/** Column widths in px: the resize handle's range, and the clamp for stored widths. */
export const MIN_WIDTH = 48
export const MAX_WIDTH = 960

/**
 * Rendered column widths for `room` px: unchanged when they fit; otherwise shrunk together to fill `room` exactly, with
 * any column that would go below MIN_WIDTH pinned there and the rest rescaled into what is left. Every column at
 * MIN_WIDTH when even that does not fit (the table then scrolls). `room <= 0` (hidden) leaves the widths unchanged.
 */
export function fitWidths(widths: readonly number[], room: number): number[] {
  room = Math.floor(room)
  const total = widths.reduce((sum, px) => sum + px, 0)
  if (room <= 0 || total <= room) return [...widths]
  if (widths.length * MIN_WIDTH >= room) return widths.map(() => MIN_WIDTH)
  const pinned = widths.map(() => false)
  let scale = 1
  for (let changed = true; changed; ) {
    const free = widths.reduce((sum, px, i) => (pinned[i] ? sum : sum + px), 0)
    scale = (room - MIN_WIDTH * pinned.filter(Boolean).length) / free
    changed = false
    widths.forEach((px, i) => {
      if (!pinned[i] && px * scale < MIN_WIDTH) pinned[i] = changed = true
    })
  }
  const shown = widths.map((px, i) => (pinned[i] ? MIN_WIDTH : Math.floor(px * scale)))
  // Flooring leaves fewer px than there are free columns; hand them out one each so the total is exactly `room`.
  let left = room - shown.reduce((sum, px) => sum + px, 0)
  return shown.map((px, i) => (!pinned[i] && left-- > 0 ? px + 1 : px))
}

/** A list column: the table's and the chooser's entry, with its default width in px. */
export type ListColumn<Id extends string = string> = {
  readonly id: Id
  readonly label: string
  readonly width: number
  readonly defaultVisible: boolean
}

/** The value a row sorts by in one column; `null` sorts last. */
export type SortKey = string | number | null
export type SortDir = 'asc' | 'desc'

export const STATUSES = ['all', 'active', 'inactive'] as const
export type Status = (typeof STATUSES)[number]

export function inTab(row: { active: boolean }, status: Status): boolean {
  return status === 'all' || row.active === (status === 'active')
}

// Case-insensitive, and "web2" before "web10".
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

function compareKeys(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0
  return collator.compare(String(a), String(b))
}

type ListConfig<Row, Id extends string, Sortable extends Id> = {
  /** Every column in its fixed order. */
  columns: readonly ListColumn<Id>[]
  /** The sort key of each scalar column; the others do not sort. */
  sortKeys: Record<Sortable, (row: Row) => SortKey>
  /** The row's name: the tie-break after the sort key. */
  name(row: Row): string
  /** The values the search box looks in. */
  fields(row: Row): readonly (string | null | undefined)[]
}

/** The pure logic behind one type's list: columns, sorting, search, tabs and the URL search schema. */
export function createListLogic<Row extends { id: number; active: boolean }, Id extends string, Sortable extends Id>(
  config: ListConfig<Row, Id, Sortable>,
) {
  const { columns, sortKeys, name, fields } = config
  const COLUMN_IDS: readonly Id[] = columns.map((c) => c.id)
  const DEFAULT_VISIBLE: readonly Id[] = columns.filter((c) => c.defaultVisible).map((c) => c.id)

  function isSortable(id: Id): id is Sortable {
    return id in sortKeys
  }

  /** Comparator for `column` in `dir`: empty values last either way; ties by name, then id, ascending. */
  function compare(column: Sortable, dir: SortDir) {
    const key = sortKeys[column]
    const sign = dir === 'asc' ? 1 : -1
    return function byColumn(a: Row, b: Row): number {
      const ka = key(a)
      const kb = key(b)
      if (ka !== null && kb !== null) {
        const order = compareKeys(ka, kb)
        if (order !== 0) return sign * order
      } else if (ka !== kb) {
        return ka === null ? 1 : -1
      }
      return collator.compare(name(a), name(b)) || a.id - b.id
    }
  }

  /** Case-insensitive substring search over the row's search fields. */
  function matches(row: Row, q: string): boolean {
    const needle = q.trim().toLowerCase()
    if (!needle) return true
    return fields(row).some((f) => f?.toLowerCase().includes(needle))
  }

  /** Rows per tab for the search `q`: each tab counts the rows it would show. */
  function tabCounts(rows: readonly Row[], q: string): Record<Status, number> {
    const found = rows.filter((r) => matches(r, q))
    return {
      all: found.length,
      active: found.filter((r) => inTab(r, 'active')).length,
      inactive: found.filter((r) => inTab(r, 'inactive')).length,
    }
  }

  /**
   * `?status=&q=&sort=&dir=` of the list page; each field falls back to its default on anything invalid, and `dir`
   * without a valid `sort` does too, so it leaves the URL. `.default()` makes each one optional for links and navigation.
   */
  const ListSearch = z
    .object({
      status: z.enum(STATUSES).default('active').catch('active'),
      q: z.union([z.string(), z.number(), z.boolean()]).transform(String).default('').catch(''),
      // Object.keys loses the key type; the keys are exactly `Sortable`.
      sort: z.enum(Object.keys(sortKeys) as [Sortable, ...Sortable[]]).optional().catch(undefined),
      dir: z.enum(['asc', 'desc']).default('asc').catch('asc'),
    })
    .transform((search) => (search.sort ? search : { ...search, dir: 'asc' as const }))

  return { COLUMN_IDS, DEFAULT_VISIBLE, isSortable, compare, matches, tabCounts, ListSearch }
}
