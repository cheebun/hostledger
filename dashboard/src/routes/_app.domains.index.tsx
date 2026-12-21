import { createFileRoute, stripSearchParams } from '@tanstack/react-router'
import { ColumnChooser } from '@/components/list/ColumnChooser'
import { FilteredList } from '@/components/list/FilteredList'
import { StatRow } from '@/components/list/StatRow'
import { serviceStatEntries } from '@/components/service/stats'
import { domainStatsQuery, domainsQuery } from '@/domains/api'
import { DomainList } from '@/domains/DomainList'
import { compare, COLUMNS, ListSearch, matches, tabCounts, useListPrefs } from '@/domains/list'
import { strings } from '@/strings'

const D = strings.domains

/** Left out of the URL, so a plain `/domains` is the default list. */
const SEARCH_DEFAULTS = { status: 'active', q: '', dir: 'asc' } as const

export const Route = createFileRoute('/_app/domains/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.domains) }] }),
  validateSearch: ListSearch,
  search: { middlewares: [stripSearchParams(SEARCH_DEFAULTS)] },
  component: DomainsPage,
})

function DomainsPage() {
  const navigate = Route.useNavigate()
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.nav.domains}</h1>
      {/* Two per row below lg, four from lg: three at md would leave one alone (spec decision 23). */}
      <StatRow query={domainStatsQuery} strings={D.stats} columns="grid-cols-2 lg:grid-cols-4" entries={serviceStatEntries} />
      <FilteredList
        query={domainsQuery}
        search={Route.useSearch()}
        setSearch={(update, replace) => void navigate({ search: update, replace })}
        compare={compare}
        matches={matches}
        tabCounts={tabCounts}
        newTo="/domains/new"
        strings={D}
        toolbar={
          <ColumnChooser
            columns={COLUMNS}
            alwaysOn="name"
            useColumnPrefs={useListPrefs}
            label={D.columnsMenu}
            resetLabel={D.resetColumns}
          />
        }
        list={({ rows, ...sortProps }) => <DomainList domains={rows} {...sortProps} />}
      />
    </div>
  )
}
