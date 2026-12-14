import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleAlertIcon, TriangleAlertIcon } from 'lucide-react'
import { apiFetch } from '@/api/client'
import { Version } from '@/api/schemas'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { isCompatible } from '@/lib/version'
import { strings } from '@/strings'

const DISMISSED_KEY = 'hostledger.compat-dismissed'

// sessionStorage throws when storage is disabled; the banner then simply cannot stay dismissed.
function readDismissed(): string | null {
  try {
    return sessionStorage.getItem(DISMISSED_KEY)
  } catch {
    return null
  }
}

function writeDismissed(coreVersion: string) {
  try {
    sessionStorage.setItem(DISMISSED_KEY, coreVersion)
  } catch {
    // see readDismissed
  }
}

/** Warns when hostledger-core is unreachable or its version does not match this dashboard. Renders nothing while
 * loading or when compatible, so the page does not shift. */
export function CompatBanner() {
  const query = useQuery({
    queryKey: ['version'],
    queryFn: ({ signal }) => apiFetch('/api/version', Version, { signal }),
    refetchInterval: 5 * 60_000,
  })
  // The core version this tab dismissed the warning for; a different core version warns again.
  const [dismissed, setDismissed] = useState(readDismissed)

  if (query.isError) {
    return (
      <Alert variant="error" className="mb-6">
        <CircleAlertIcon aria-hidden />
        <AlertTitle>{strings.compat.unreachable}</AlertTitle>
        <AlertAction>
          <Button
            variant="outline"
            className="h-11 sm:h-11"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {strings.compat.retry}
          </Button>
        </AlertAction>
      </Alert>
    )
  }

  const core = query.data?.version
  if (core === undefined || dismissed === core || isCompatible(__DASHBOARD_VERSION__, core)) return null
  return (
    <Alert variant="warning" className="mb-6">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle className="wrap-anywhere">{strings.compat.incompatible(__DASHBOARD_VERSION__, core)}</AlertTitle>
      <AlertAction>
        <Button
          variant="outline"
          className="h-11 sm:h-11"
          onClick={() => {
            writeDismissed(core)
            setDismissed(core)
          }}
        >
          {strings.compat.dismiss}
        </Button>
      </AlertAction>
    </Alert>
  )
}
