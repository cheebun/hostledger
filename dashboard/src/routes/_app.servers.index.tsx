import { createFileRoute, stripSearchParams } from '@tanstack/react-router'
import { FilteredList } from '@/components/list/FilteredList'
import { serversQuery } from '@/servers/api'
import { compare, ListSearch, matches, tabCounts } from '@/servers/list'
import { ServerList } from '@/servers/ServerList'
import { ColumnChooser, ShortHostnamesSwitch } from '@/servers/ListToolbar'
import { StatRow } from '@/servers/StatRow'
import { strings } from '@/strings'

/** Left out of the URL, so a plain `/servers` is the default list. */
const SEARCH_DEFAULTS = { status: 'active', q: '', dir: 'asc' } as const

export const Route = createFileRoute('/_app/servers/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.servers) }] }),
  validateSearch: ListSearch,
  search: { middlewares: [stripSearchParams(SEARCH_DEFAULTS)] },
  component: ServersPage,
})

function ServersPage() {
  const navigate = Route.useNavigate()
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.nav.servers}</h1>
      <StatRow />
      <FilteredList
        query={serversQuery}
        search={Route.useSearch()}
        setSearch={(update, replace) => void navigate({ search: update, replace })}
        compare={compare}
        matches={matches}
        tabCounts={tabCounts}
        newTo="/servers/new"
        strings={strings.servers}
        toolbar={
          <>
            <ColumnChooser />
            <ShortHostnamesSwitch />
          </>
        }
        list={({ rows, ...sortProps }) => <ServerList servers={rows} {...sortProps} />}
      />
    </div>
  )
}
