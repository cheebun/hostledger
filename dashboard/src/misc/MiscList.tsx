import { dueCell, ServiceList } from '@/components/service/ServiceList'
import { strings } from '@/strings'
import { COLUMNS, isSortable, useListPrefs, type SortableColumnId, type SortDir } from './list'
import type { Misc } from './schemas'

const M = strings.misc

function provider(m: Misc) {
  return m.provider?.name ?? M.none
}

/** The misc-only cells; the shared ones are in `ServiceList`. */
const CELLS = {
  provider,
  next_due: dueCell,
}

type SortProps = {
  /** The column the rows are sorted by, if any; the rows come sorted. */
  sort?: SortableColumnId
  dir: SortDir
  /** A sortable header was activated. */
  onSort(id: SortableColumnId): void
}

/** The misc services list: the shared service list with the provider column ("None" without one). */
export function MiscList({ misc, ...sortProps }: { misc: Misc[] } & SortProps) {
  return (
    <ServiceList
      rows={misc}
      columns={COLUMNS}
      cells={CELLS}
      useColumnPrefs={useListPrefs}
      isSortable={isSortable}
      {...sortProps}
      regionLabel={M.tableRegion}
      resizeLabel={M.resizeColumn}
      to="/services/$id"
      provider={provider}
      dueOn={M.nextDueOn}
    />
  )
}
