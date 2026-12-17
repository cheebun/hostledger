import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlertIcon, RefreshCwIcon, TriangleAlertIcon } from 'lucide-react'
import { ApiError } from '@/api/client'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { strings } from '@/strings'
import { ratesQuery, refreshAndWait } from './api'
import { COMMON_CURRENCIES, formatUtc, trimRate } from './format'
import type { Rates } from './schemas'

const R = strings.rates
// 44 px touch targets at every width.
const BUTTON_CLASS = 'h-11 sm:h-11'

const isDisabled = (e: unknown) => e instanceof ApiError && e.status === 409

function refreshError(e: unknown): string {
  if (isDisabled(e)) return R.disabled
  if (e instanceof ApiError) return e.status === 429 ? R.retryIn(e.retryAfter) : e.message
  return strings.api.unexpected
}

/** Settings card: when and from which day the stored exchange rates are, the last fetch error, and a manual refresh. */
export function RatesCard() {
  const headingId = useId()
  const queryClient = useQueryClient()
  const rates = useQuery(ratesQuery)
  const [status, setStatus] = useState('')
  const refresh = useMutation({
    mutationFn: refreshAndWait,
    onMutate: () => setStatus(''),
    onSuccess: (after, before) => {
      if (!after) return setStatus(R.stillRunning)
      queryClient.setQueryData(ratesQuery.queryKey, after)
      setStatus(after.fetched_at !== before.fetched_at ? R.updated : R.fetchFailed)
    },
  })

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="font-semibold text-lg">
          {R.title}
        </h2>
        <Button
          variant="outline"
          className={BUTTON_CLASS}
          loading={refresh.isPending}
          // A server that never fetches (reported up front, or by a 409): trying cannot help.
          disabled={!rates.data?.enabled || isDisabled(refresh.error)}
          onClick={() => rates.data && refresh.mutate(rates.data)}
        >
          <RefreshCwIcon aria-hidden />
          {R.refresh}
        </Button>
      </div>
      <p role="status" className="text-muted-foreground text-sm empty:sr-only">
        {refresh.isError ? refreshError(refresh.error) : rates.data?.enabled === false ? R.disabled : status}
      </p>
      {rates.isPending ? (
        <Spinner className="size-6" />
      ) : rates.isError ? (
        <Alert variant="error">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{R.loadFailed}</AlertTitle>
          <AlertAction>
            <Button variant="outline" className={BUTTON_CLASS} loading={rates.isFetching} onClick={() => void rates.refetch()}>
              {R.retry}
            </Button>
          </AlertAction>
        </Alert>
      ) : (
        <Details data={rates.data} />
      )}
    </section>
  )
}

function Details({ data }: { data: Rates }) {
  const count = Object.keys(data.rates).length
  return (
    <>
      {data.last_error_at !== null && (
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>
            {R.lastError} <Timestamp seconds={data.last_error_at} />
          </AlertTitle>
          {data.last_error && <AlertDescription className="wrap-anywhere">{data.last_error}</AlertDescription>}
        </Alert>
      )}
      {data.fetched_at === null ? (
        <p className="text-muted-foreground">{R.neverFetched}</p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{R.sourceDate}</dt>
          <dd>{data.source_date}</dd>
          <dt className="text-muted-foreground">{R.lastFetch}</dt>
          <dd>
            <Timestamp seconds={data.fetched_at} />
          </dd>
          <dt className="text-muted-foreground">{R.currencies}</dt>
          <dd>{count}</dd>
        </dl>
      )}
      {count > 0 && (
        <table className="w-full max-w-xs text-sm tabular-nums">
          <caption className="sr-only">{R.tableCaption}</caption>
          <thead>
            <tr className="border-b text-muted-foreground">
              <th scope="col" className="py-1 text-left font-medium">
                {R.currency}
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                {R.perUsd}
              </th>
            </tr>
          </thead>
          <tbody>
            {COMMON_CURRENCIES.map((code) => (
              <tr key={code}>
                <th scope="row" className="py-1 text-left font-normal">
                  {code}
                </th>
                <td className="py-1 text-right">{data.rates[code] ? trimRate(data.rates[code]) : R.noRate}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}

/** A UTC time that never breaks across lines (a hyphen is a break opportunity). */
function Timestamp({ seconds }: { seconds: number }) {
  return (
    <time dateTime={new Date(seconds * 1000).toISOString()} className="whitespace-nowrap">
      {formatUtc(seconds)}
    </time>
  )
}
