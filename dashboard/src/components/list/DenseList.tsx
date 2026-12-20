import { Link, type LinkProps } from '@tanstack/react-router'
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { MAX_WIDTH, MIN_WIDTH, type ListColumn, type SortDir } from './list'
import type { ColumnPrefs } from './listPrefs'

/** The part of a list's prefs store the table reads: the zustand hook from `createListPrefs`. */
type UseColumnPrefs<Id extends string> = <T>(select: (prefs: ColumnPrefs<Id> & { setWidth(id: Id, px: number): void }) => T) => T

/** Arrow-key steps of a resize handle, in px. */
const STEP = 8
const SHIFT_STEP = 32
/** Hit width of a resize handle, in px, centred on the column's end edge. */
const HANDLE = 24

function clampWidth(px: number): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(px)))
}

/** The element's content width, kept current by a ResizeObserver; 0 while it is hidden. */
function useContentWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(el)
    return function stopObserving() {
      observer.disconnect()
    }
  }, [ref])
  return width
}

type HandleProps = {
  column: ListColumn
  /** The handle's accessible name. */
  label: string
  /** The column's width in px before any scaling to the container. */
  value: number
  /** Rendered px per stored px, so a drag follows the pointer. */
  scale: number
  /** The handle's left edge in the table, in px. */
  left: number
  /** A drag in progress: the width to show, not yet stored. */
  onPreview(px: number): void
  /** Stores `px`, or with `null` drops the preview unchanged. */
  onCommit(px: number | null): void
}

/** The separator on a column's end edge: pointer drag (captured), arrow keys, double-click for the default width. */
function ResizeHandle({ column, label, value, scale, left, onPreview, onCommit }: HandleProps) {
  const drag = useRef<{ x: number; px: number; scale: number } | null>(null)

  function widthAt(clientX: number): number {
    const start = drag.current!
    return clampWidth(start.px + (clientX - start.x) / start.scale)
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.focus()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, px: value, scale }
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (drag.current) onPreview(widthAt(e.clientX))
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    const px = widthAt(e.clientX)
    const moved = px !== drag.current.px
    drag.current = null
    onCommit(moved ? px : null)
  }

  function onPointerCancel() {
    drag.current = null
    onCommit(null)
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const sign = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (sign === 0) return
    e.preventDefault()
    onCommit(clampWidth(value + sign * (e.shiftKey ? SHIFT_STEP : STEP)))
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      style={{ left, width: HANDLE }}
      className="absolute top-0 z-10 h-11 cursor-col-resize touch-none select-none rounded-sm outline-none after:absolute after:inset-y-2 after:start-1/2 after:w-px after:bg-border hover:after:bg-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:after:bg-foreground"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onDoubleClick={() => onCommit(column.width)}
      onKeyDown={onKeyDown}
    />
  )
}

const CELL = 'truncate p-2 align-middle'

type SortProps<Id extends string, Sortable extends Id> = {
  isSortable(id: Id): id is Sortable
  /** The column the rows are sorted by, if any; the rows come sorted. */
  sort?: Sortable
  dir: SortDir
  /** A sortable header was activated. */
  onSort(id: Sortable): void
}

/** A header cell: scalar columns hold a button that sorts by them, with `aria-sort` on the cell while they do. */
function HeaderCell<Id extends string, Sortable extends Id>({
  column,
  isSortable,
  sort,
  dir,
  onSort,
}: { column: ListColumn<Id> } & SortProps<Id, Sortable>) {
  const id = column.id
  if (!isSortable(id)) {
    return (
      <th scope="col" className="h-11 truncate px-2 text-start align-middle font-medium">
        {column.label}
      </th>
    )
  }
  const sorted = sort === id
  const Arrow = dir === 'asc' ? ArrowUpIcon : ArrowDownIcon
  return (
    <th
      scope="col"
      aria-sort={sorted ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
      className="h-11 p-0 text-start align-middle font-medium"
    >
      <button
        type="button"
        className="flex h-11 w-full items-center gap-1 rounded-sm px-2 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => onSort(id)}
      >
        <span className="truncate">{column.label}</span>
        {sorted && <Arrow aria-hidden className="size-3.5 shrink-0" />}
      </button>
    </th>
  )
}

export type DenseListProps<Row extends { id: number }, Id extends string, Sortable extends Id> = SortProps<Id, Sortable> & {
  rows: readonly Row[]
  /** Every column in its fixed order; the store's `visible` picks the shown ones. */
  columns: readonly ListColumn<Id>[]
  /** What each column's cell shows. */
  cells: Record<Id, (row: Row) => ReactNode>
  /** The list's prefs store (`visible`, `widths`, `setWidth`). */
  useColumnPrefs: UseColumnPrefs<Id>
  /** The table frame's accessible name. */
  regionLabel: string
  /** A resize handle's accessible name. */
  resizeLabel(column: string): string
  /** Where a row's card links to. */
  link(row: Row): LinkProps
  /** Rows shown muted (inactive). */
  muted(row: Row): boolean
  /** A card's content below `md`. */
  card(row: Row): ReactNode
}

type TableProps<Row extends { id: number }, Id extends string, Sortable extends Id> = Omit<
  DenseListProps<Row, Id, Sortable>,
  'link' | 'card'
>

/**
 * The table from `md`: the visible columns of the list preferences at their stored widths, scaled down together when
 * they add up to more than the container, but never below the minimum width; when they still don't fit, the table
 * scrolls sideways inside its frame, never the page. Cells truncate with an ellipsis.
 */
function DenseTable<Row extends { id: number }, Id extends string, Sortable extends Id>({
  rows,
  columns: allColumns,
  cells,
  useColumnPrefs,
  regionLabel,
  resizeLabel,
  muted,
  ...sortProps
}: TableProps<Row, Id, Sortable>) {
  const visible = useColumnPrefs((p) => p.visible)
  const widths = useColumnPrefs((p) => p.widths)
  const setWidth = useColumnPrefs((p) => p.setWidth)
  const [preview, setPreview] = useState<{ id: Id; px: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const room = useContentWidth(box)

  const columns = allColumns.filter((c) => visible.includes(c.id))
  const stored = columns.map((c) => (preview?.id === c.id ? preview.px : (widths[c.id] ?? c.width)))
  const total = stored.reduce((sum, px) => sum + px, 0)
  const scale = room > 0 && total > room ? room / total : 1
  // Rounded down, so scaled columns that keep their minimum never add up to more than the room.
  const shown = stored.map((px) => Math.max(MIN_WIDTH, Math.floor(px * scale)))
  const tableWidth = shown.reduce((sum, px) => sum + px, 0)
  const scrolls = room > 0 && tableWidth > room
  const edges = shown.map((_, i) => shown.slice(0, i + 1).reduce((sum, px) => sum + px, 0))

  return (
    <div
      ref={box}
      role="region"
      aria-label={regionLabel}
      // A Tab stop only while it scrolls, so keyboard users can scroll it; otherwise Tab goes straight to the handles.
      tabIndex={scrolls ? 0 : undefined}
      className="relative hidden overflow-x-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring md:block"
    >
      {/* Before the table, so Tab reaches the handles before the rows; positioned over the header row. */}
      {columns.map((c, i) => (
        <ResizeHandle
          key={c.id}
          column={c}
          label={resizeLabel(c.label)}
          value={stored[i]}
          scale={scale}
          left={Math.max(0, Math.min(edges[i] - HANDLE / 2, tableWidth - HANDLE))}
          onPreview={(px) => setPreview({ id: c.id, px })}
          onCommit={(px) => {
            if (px !== null) setWidth(c.id, px)
            setPreview(null)
          }}
        />
      ))}
      <table className="table-fixed text-sm" style={{ width: tableWidth }}>
        <colgroup>
          {columns.map((c, i) => (
            <col key={c.id} style={{ width: shown[i] }} />
          ))}
        </colgroup>
        <thead>
          <tr className="border-b text-muted-foreground">
            {columns.map((c) => (
              <HeaderCell key={c.id} column={c} {...sortProps} />
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={muted(r) ? 'border-b text-muted-foreground' : 'border-b'}>
              {columns.map((c) => (
                <td key={c.id} className={CELL}>
                  {cells[c.id](r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A list: the table from `md` (see DenseTable), linked cards below, both in the order given; muted rows are greyed. */
export function DenseList<Row extends { id: number }, Id extends string, Sortable extends Id>({
  link,
  card,
  ...tableProps
}: DenseListProps<Row, Id, Sortable>) {
  const { rows, muted } = tableProps
  return (
    <>
      <DenseTable {...tableProps} />
      <ul className="flex flex-col gap-3 md:hidden">
        {rows.map((r) => (
          <li key={r.id}>
            <Link
              {...link(r)}
              className={`flex flex-col gap-1 rounded-lg border p-3 wrap-anywhere hover:bg-accent ${muted(r) ? 'text-muted-foreground' : ''}`}
            >
              {card(r)}
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
