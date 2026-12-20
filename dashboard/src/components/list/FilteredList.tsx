import { useQuery, type QueryKey, type UseQueryOptions } from '@tanstack/react-query'
import { Link, useRouter, type LinkProps } from '@tanstack/react-router'
import { CircleAlertIcon, PlusIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { strings } from '@/strings'
import { inTab, STATUSES, type SortDir, type Status } from './list'

/** The list page's URL search, `?status=&q=&sort=&dir=`. */
export type ListSearchState<Sortable extends string> = { status: Status; q: string; sort?: Sortable; dir: SortDir }

/** The rows, sorted, and the header sort state for one type's list. */
export type ListView<Row, Sortable extends string> = {
  rows: Row[]
  sort?: Sortable
  dir: SortDir
  onSort(id: Sortable): void
}

type FilteredListProps<
  Row extends { active: boolean },
  Sortable extends string,
  Data extends { items: Row[] },
  Key extends QueryKey,
> = {
  /** The list query. */
  query: UseQueryOptions<Data, Error, Data, Key>
  /** The route's validated search. */
  search: ListSearchState<Sortable>
  /** The route's navigate, narrowed to a search update; `replace` keeps the history entry. */
  setSearch(update: (prev: ListSearchState<Sortable>) => ListSearchState<Sortable>, replace?: boolean): void
  compare(column: Sortable, dir: SortDir): (a: Row, b: Row) => number
  matches(row: Row, q: string): boolean
  tabCounts(rows: readonly Row[], q: string): Record<Status, number>
  /** Where the new button leads. */
  newTo: LinkProps['to']
  strings: {
    new: string
    statusTabs: string
    statuses: Record<Status, string>
    search: string
    noMatches: string
    loadFailed: string
    retry: string
  }
  /** The type's own toolbar controls, after the search box. */
  toolbar: ReactNode
  /** The type's list of the filtered, sorted rows. */
  list(view: ListView<Row, Sortable>): ReactNode
}

const BUTTON_CLASS = 'h-11 sm:h-11'

/**
 * The list page's body: the toolbar (status tabs with counts, search box, `toolbar`, new button) and the list filtered
 * and sorted from the URL, or the new button alone with the loading, error (with Retry) or empty state.
 */
export function FilteredList<
  Row extends { active: boolean },
  Sortable extends string,
  Data extends { items: Row[] },
  Key extends QueryKey,
>(
  props: FilteredListProps<Row, Sortable, Data, Key>,
) {
  const { query, newTo, strings: S } = props
  const list = useQuery(query)
  // Ends the list toolbar (after tabs, search and the view choices); on its own row while there is no list.
  const newButton = (
    <Button className={`ms-auto ${BUTTON_CLASS}`} render={<Link to={newTo} />}>
      <PlusIcon aria-hidden />
      {S.new}
    </Button>
  )
  return (
    <>
      {list.isSuccess && list.data.items.length > 0 ? (
        <Toolbar {...props} rows={list.data.items} newButton={newButton} />
      ) : (
        <div className="flex">{newButton}</div>
      )}
      {list.isPending ? (
        <Spinner className="size-6" />
      ) : list.isError ? (
        <Alert variant="error">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{S.loadFailed}</AlertTitle>
          <AlertAction>
            <Button variant="outline" className={BUTTON_CLASS} loading={list.isFetching} onClick={() => void list.refetch()}>
              {S.retry}
            </Button>
          </AlertAction>
        </Alert>
      ) : (
        list.data.items.length === 0 && <p className="text-muted-foreground">{strings.empty.body}</p>
      )}
    </>
  )
}

/**
 * The search box's text. It is local, so fast typing never waits for the URL; it follows `q` whenever the URL changes
 * by anything but typing (Back, Forward, a link), and typing replaces the history entry instead of pushing one.
 */
function useSearchText(q: string, onType: (text: string) => void) {
  const router = useRouter()
  const [text, setText] = useState(q)
  const typing = useRef(false)

  useEffect(() => {
    return router.history.subscribe(({ action }) => {
      if (action.type !== 'REPLACE') typing.current = false
    })
  }, [router])

  useEffect(() => {
    if (!typing.current) setText(q)
  }, [q])

  function type(value: string) {
    typing.current = true
    setText(value)
    onType(value)
  }

  return [text, type] as const
}

function Toolbar<
  Row extends { active: boolean },
  Sortable extends string,
  Data extends { items: Row[] },
  Key extends QueryKey,
>({
  rows: all,
  newButton,
  search,
  setSearch,
  compare,
  matches,
  tabCounts,
  strings: S,
  toolbar,
  list,
}: FilteredListProps<Row, Sortable, Data, Key> & { rows: Row[]; newButton: ReactNode }) {
  const { status, q, sort, dir } = search
  const [text, type] = useSearchText(q, (value) => {
    setSearch((prev) => ({ ...prev, q: value }), true)
  })

  const counts = tabCounts(all, q)
  const rows = all.filter((r) => inTab(r, status) && matches(r, q))
  if (sort) rows.sort(compare(sort, dir))

  function onSort(id: Sortable) {
    setSearch((prev) => ({ ...prev, sort: id, dir: prev.sort === id && prev.dir === 'asc' ? 'desc' : 'asc' }))
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Tabs value={status} onValueChange={(value: Status) => setSearch((prev) => ({ ...prev, status: value }))}>
          {/* Full muted colour: coss's 72 % tint fails contrast on the unselected tabs. */}
          <TabsList aria-label={S.statusTabs} className="text-muted-foreground">
            {STATUSES.map((s) => (
              <TabsTab key={s} value={s} className="h-11 px-3 sm:h-11">
                {S.statuses[s]} <span className="tabular-nums">{counts[s]}</span>
              </TabsTab>
            ))}
          </TabsList>
        </Tabs>
        <Input
          type="search"
          aria-label={S.search}
          placeholder={S.search}
          autoComplete="off"
          value={text}
          onChange={(e) => type(e.target.value)}
          className="sm:w-64 *:data-[slot=input]:h-11 *:data-[slot=input]:leading-11"
        />
        {toolbar}
        {newButton}
      </div>
      {rows.length === 0 ? <p className="text-muted-foreground">{S.noMatches}</p> : list({ rows, sort, dir, onSort })}
    </div>
  )
}
