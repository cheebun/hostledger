import { createFileRoute, stripSearchParams } from '@tanstack/react-router'
import { ColumnChooser } from '@/components/list/ColumnChooser'
import { FilteredList } from '@/components/list/FilteredList'
import { StatRow } from '@/components/list/StatRow'
import { serviceStatEntries } from '@/components/service/stats'
import { miscListQuery, miscStatsQuery } from '@/misc/api'
import { compare, COLUMNS, ListSearch, matches, tabCounts, useListPrefs } from '@/misc/list'
import { MiscList } from '@/misc/MiscList'
import { strings } from '@/strings'

const M = strings.misc

/** Left out of the URL, so a plain `/services` is the default list. */
const SEARCH_DEFAULTS = { status: 'active', q: '', dir: 'asc' } as const

export const Route = createFileRoute('/_app/services/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.services) }] }),
  validateSearch: ListSearch,
  search: { middlewares: [stripSearchParams(SEARCH_DEFAULTS)] },
  component: ServicesPage,
})

function ServicesPage() {
  const navigate = Route.useNavigate()
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.nav.services}</h1>
      {/* Two per row below lg, four from lg: three at md would leave one alone (spec decision 23). */}
      <StatRow query={miscStatsQuery} strings={M.stats} columns="grid-cols-2 lg:grid-cols-4" entries={serviceStatEntries} />
      <FilteredList
        query={miscListQuery}
        search={Route.useSearch()}
        setSearch={(update, replace) => void navigate({ search: update, replace })}
        compare={compare}
        matches={matches}
        tabCounts={tabCounts}
        newTo="/services/new"
        strings={M}
        toolbar={
          <ColumnChooser
            columns={COLUMNS}
            alwaysOn="name"
            useColumnPrefs={useListPrefs}
            label={M.columnsMenu}
            resetLabel={M.resetColumns}
          />
        }
        list={({ rows, ...sortProps }) => <MiscList misc={rows} {...sortProps} />}
      />
    </div>
  )
}
