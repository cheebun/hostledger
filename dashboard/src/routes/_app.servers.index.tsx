import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute, stripSearchParams, useRouter } from '@tanstack/react-router'
import { CircleAlertIcon, PlusIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { serversQuery } from '@/servers/api'
import { compare, inTab, ListSearch, matches, STATUSES, tabCounts, type SortableColumnId, type Status } from '@/servers/list'
import { ServerList } from '@/servers/ServerList'
import { ColumnChooser, ShortHostnamesSwitch } from '@/servers/ListToolbar'
import type { Server } from '@/servers/schemas'
import { StatRow } from '@/servers/StatRow'
import { strings } from '@/strings'

const S = strings.servers

/** Left out of the URL, so a plain `/servers` is the default list. */
const SEARCH_DEFAULTS = { status: 'active', q: '', dir: 'asc' } as const

export const Route = createFileRoute('/_app/servers/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.servers) }] }),
  validateSearch: ListSearch,
  search: { middlewares: [stripSearchParams(SEARCH_DEFAULTS)] },
  component: ServersPage,
})

const BUTTON_CLASS = 'h-11 sm:h-11'

function ServersPage() {
  const list = useQuery(serversQuery)
  // Ends the list toolbar (after tabs, search and the view choices); on its own row while there is no list.
  const newButton = (
    <Button className={`ms-auto ${BUTTON_CLASS}`} render={<Link to="/servers/new" />}>
      <PlusIcon aria-hidden />
      {S.new}
    </Button>
  )
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.nav.servers}</h1>
      <StatRow />
      {list.isSuccess && list.data.items.length > 0 ? (
        <FilteredList servers={list.data.items} newButton={newButton} />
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
    </div>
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

/**
 * The toolbar (status tabs with counts, search box, column chooser, short-hostnames switch, `newButton`) and the list
 * filtered and sorted from the URL (`?status=&q=&sort=&dir=`).
 */
function FilteredList({ servers, newButton }: { servers: Server[]; newButton: ReactNode }) {
  const { status, q, sort, dir } = Route.useSearch()
  const navigate = Route.useNavigate()
  const [text, type] = useSearchText(q, (value) => {
    void navigate({ search: (prev) => ({ ...prev, q: value }), replace: true })
  })

  const counts = tabCounts(servers, q)
  const rows = servers.filter((s) => inTab(s, status) && matches(s, q))
  if (sort) rows.sort(compare(sort, dir))

  function onSort(id: SortableColumnId) {
    void navigate({ search: (prev) => ({ ...prev, sort: id, dir: prev.sort === id && prev.dir === 'asc' ? 'desc' : 'asc' }) })
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Tabs value={status} onValueChange={(value: Status) => void navigate({ search: (prev) => ({ ...prev, status: value }) })}>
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
        <ColumnChooser />
        <ShortHostnamesSwitch />
        {newButton}
      </div>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">{S.noMatches}</p>
      ) : (
        <ServerList servers={rows} sort={sort} dir={dir} onSort={onSort} />
      )}
    </div>
  )
}
