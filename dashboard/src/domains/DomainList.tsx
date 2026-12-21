import { dueCell, ServiceList } from '@/components/service/ServiceList'
import { strings } from '@/strings'
import { COLUMNS, isSortable, useListPrefs, type SortableColumnId, type SortDir } from './list'
import type { Domain } from './schemas'

const D = strings.domains

/** The domain-only cells; the shared ones are in `ServiceList`. */
const CELLS = {
  registrar(d: Domain) { return d.registrar.name },
  expires: dueCell,
  suffix(d: Domain) { return d.suffix },
  nameservers(d: Domain) { return [d.ns1, d.ns2, d.ns3].filter(Boolean).join(', ') },
}

type SortProps = {
  /** The column the rows are sorted by, if any; the rows come sorted. */
  sort?: SortableColumnId
  dir: SortDir
  /** A sortable header was activated. */
  onSort(id: SortableColumnId): void
}

/** The domains list: the shared service list with the registrar, suffix and nameservers columns. */
export function DomainList({ domains, ...sortProps }: { domains: Domain[] } & SortProps) {
  return (
    <ServiceList
      rows={domains}
      columns={COLUMNS}
      cells={CELLS}
      useColumnPrefs={useListPrefs}
      isSortable={isSortable}
      {...sortProps}
      regionLabel={D.tableRegion}
      resizeLabel={D.resizeColumn}
      to="/domains/$id"
      provider={(d) => d.registrar.name}
      dueOn={D.expiresOn}
    />
  )
}
