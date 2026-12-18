import { Link } from '@tanstack/react-router'
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { discountText, formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import { strings } from '@/strings'
import { portText, sizeText } from './format'
import { COLUMNS, isSortable, MAX_WIDTH, MIN_WIDTH, shortHostname, type Column, type ColumnId, type SortableColumnId, type SortDir } from './list'
import { useListPrefs } from './listPrefs'
import type { Server } from './schemas'

const S = strings.servers

/** "$12.50 · Monthly": the native price with its term. */
export const priceText = (s: Server) => S.priceTerm(formatMoney(s.price_cents, s.currency), strings.price.terms[s.term])

/** Inactive, Promo, Flash and Keep as badges, in that order; nothing when none is set. `inline` keeps them to one
 * line (table cells): badges that don't fit wrap onto lines the list's one-badge height hides, and a lone badge wider
 * than the cell ends in an ellipsis; all of them stay in the DOM text. */
export function ServerFlags({ server, inline = false }: { server: Server; inline?: boolean }) {
  const flags = [
    [!server.active, S.inactive],
    [server.promo, S.promo],
    [server.flash, S.flash],
    [server.keep, S.keep],
  ] as const
  const set = flags.filter(([on]) => on).map(([, label]) => label)
  if (set.length === 0) return null
  return (
    // h-5.5 is one badge: text-xs line (16 px) + py-0.5 + border.
    <ul aria-label={S.flags} className={cn('flex flex-wrap gap-x-1.5', inline ? 'h-5.5 overflow-hidden' : 'gap-y-1.5')}>
      {set.map((label) => (
        <li key={label} className={cn('rounded-sm border px-1.5 py-0.5 font-medium text-foreground text-xs', inline && 'min-w-0 truncate')}>
          {label}
        </li>
      ))}
    </ul>
  )
}

/** The hostname as the list shows it: up to its first dot while short hostnames are on, the full name always read
 * out (it stays the link's accessible name). */
function HostnameText({ hostname }: { hostname: string }) {
  const shown = useListPrefs((p) => p.shortHostnames) ? shortHostname(hostname) : hostname
  if (shown === hostname) return hostname
  return (
    <>
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{hostname}</span>
    </>
  )
}

function detail(s: Server) {
  return { to: '/servers/$id', params: { id: String(s.id) } } as const
}

/** What each column's cell shows; the full value is on the detail page. */
const CELLS = {
  hostname(s) {
    return (
      <Link {...detail(s)} className="block truncate font-medium leading-11 underline-offset-4 hover:underline">
        <HostnameText hostname={s.hostname} />
      </Link>
    )
  },
  provider(s) { return s.provider?.name },
  location(s) { return s.location?.name },
  price(s) { return priceText(s) },
  next_due(s) { return s.next_due_date ?? S.notSet },
  labels(s) { return s.labels.map((l) => l.name).join(', ') },
  flags(s) { return <ServerFlags server={s} inline /> },
  plan(s) { return s.plan },
  os(s) { return s.os?.name },
  virt(s) { return S.virts[s.virt] },
  cpu(s) { return s.cpu_cores },
  ram(s) { return s.ram_mb !== null && sizeText(s.ram_mb) },
  disk(s) { return s.disks.map((d) => `${sizeText(d.size_mb)} ${S.medias[d.media]}`).join(' + ') },
  bandwidth(s) { return s.bandwidth_mb === null ? S.unlimited : sizeText(s.bandwidth_mb) },
  port(s) { return s.port_speed_mbps !== null && portText(s.port_speed_mbps) },
  network(s) { return s.network_type && S.networkTypes[s.network_type] },
  ips(s) { return s.ips.join(', ') },
  yearly(s) {
    if (s.term === 'one_time') return null
    return s.yearly_cents === null ? S.notConverted : formatMoney(s.yearly_cents, s.display_currency)
  },
  discount(s) { return s.discount && discountText(s.discount, s.display_currency).label },
  initial_price(s) {
    return s.initial_price_cents !== null && s.initial_currency && formatMoney(s.initial_price_cents, s.initial_currency)
  },
  owned_since(s) { return s.owned_since },
  transferrable(s) { return s.transferrable ? S.yes : S.no },
} satisfies Record<ColumnId, (s: Server) => ReactNode>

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
  column: Column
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
function ResizeHandle({ column, value, scale, left, onPreview, onCommit }: HandleProps) {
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
      aria-label={S.resizeColumn(column.label)}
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

/**
 * The table from `md`: the visible columns of the list preferences at their stored widths, scaled down together when
 * they add up to more than the container, but never below the minimum width; when they still don't fit, the table
 * scrolls sideways inside its frame, never the page. Cells truncate with an ellipsis.
 */
type SortProps = {
  /** The column the rows are sorted by, if any; the rows come sorted. */
  sort?: SortableColumnId
  dir: SortDir
  /** A sortable header was activated. */
  onSort(id: SortableColumnId): void
}

/** A header cell: scalar columns hold a button that sorts by them, with `aria-sort` on the cell while they do. */
function HeaderCell({ column, sort, dir, onSort }: { column: Column } & SortProps) {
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

function ServerTable({ servers, ...sortProps }: { servers: Server[] } & SortProps) {
  const visible = useListPrefs((p) => p.visible)
  const widths = useListPrefs((p) => p.widths)
  const setWidth = useListPrefs((p) => p.setWidth)
  const [preview, setPreview] = useState<{ id: ColumnId; px: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const room = useContentWidth(box)

  const columns = COLUMNS.filter((c) => visible.includes(c.id))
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
      aria-label={S.tableRegion}
      // A Tab stop only while it scrolls, so keyboard users can scroll it; otherwise Tab goes straight to the handles.
      tabIndex={scrolls ? 0 : undefined}
      className="relative hidden overflow-x-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring md:block"
    >
      {/* Before the table, so Tab reaches the handles before the rows; positioned over the header row. */}
      {columns.map((c, i) => (
        <ResizeHandle
          key={c.id}
          column={c}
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
          {servers.map((s) => (
            <tr key={s.id} className={s.active ? 'border-b' : 'border-b text-muted-foreground'}>
              {columns.map((c) => (
                <td key={c.id} className={CELL}>
                  {CELLS[c.id](s)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * The list: a table from `md` (see ServerTable), cards below, both in the order given; inactive servers are muted and
 * flagged. Every row links to the server's detail page.
 */
export function ServerList({ servers, ...sortProps }: { servers: Server[] } & SortProps) {
  return (
    <>
      <ServerTable servers={servers} {...sortProps} />
      <ul className="flex flex-col gap-3 md:hidden">
        {servers.map((s) => (
          <li key={s.id}>
            <Link
              {...detail(s)}
              className={`flex flex-col gap-1 rounded-lg border p-3 wrap-anywhere hover:bg-accent ${s.active ? '' : 'text-muted-foreground'}`}
            >
              <span className="font-medium">
                <HostnameText hostname={s.hostname} />
              </span>
              <span className="text-sm">
                {[s.provider?.name, s.location?.name].filter(Boolean).join(' · ')}
              </span>
              <span className="text-sm">
                {priceText(s)}
                {s.next_due_date && ` · ${S.due(s.next_due_date)}`}
              </span>
              <ServerFlags server={s} />
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
