import { useQuery, type QueryKey, type UseQueryOptions } from '@tanstack/react-query'
import { CircleAlertIcon } from 'lucide-react'
import { Alert, AlertTitle } from '@/components/ui/alert'

/** One stat: its label, its value, and an optional note under the value. */
export type Stat = [label: string, value: string, note?: string]

type StatRowProps<Data extends { not_converted: number }, Key extends QueryKey> = {
  /** The stats query; its data carries how many items a missing rate leaves out of the sums. */
  query: UseQueryOptions<Data, Error, Data, Key>
  strings: {
    /** Name of the row's region. */
    label: string
    loadFailed: string
    notConverted(n: number): string
  }
  /** The stats shown, in order; `note` is the not-converted note, or `undefined` when every item converted. */
  entries(data: Data, note: string | undefined): Stat[]
  /** The grid's column classes per breakpoint. */
  columns: string
}

/** A row of stats from one query; nothing while they load, an alert in their place when they fail. */
export function StatRow<Data extends { not_converted: number }, Key extends QueryKey>({
  query,
  strings,
  entries,
  columns,
}: StatRowProps<Data, Key>) {
  const { data, isError } = useQuery(query)
  if (!data) {
    if (!isError) return null
    return (
      <section aria-label={strings.label}>
        <Alert variant="error">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{strings.loadFailed}</AlertTitle>
        </Alert>
      </section>
    )
  }
  const note = data.not_converted > 0 ? strings.notConverted(data.not_converted) : undefined
  return (
    <section aria-label={strings.label}>
      <dl className={`grid gap-3 ${columns}`}>
        {entries(data, note).map(([label, value, note]) => (
          <div key={label} className="flex min-w-0 flex-col gap-1 rounded-xl border p-4">
            <dt className="text-muted-foreground text-sm">{label}</dt>
            <dd className="wrap-anywhere font-semibold text-xl tabular-nums">{value}</dd>
            {note && <dd className="text-muted-foreground text-xs">{note}</dd>}
          </div>
        ))}
      </dl>
    </section>
  )
}
