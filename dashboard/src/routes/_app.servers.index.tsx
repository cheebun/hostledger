import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { CircleAlertIcon, PlusIcon } from 'lucide-react'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { serversQuery } from '@/servers/api'
import { ServerList } from '@/servers/ServerList'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/servers/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.servers) }] }),
  component: ServersPage,
})

const BUTTON_CLASS = 'h-11 sm:h-11'

function ServersPage() {
  const list = useQuery(serversQuery)
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-bold text-2xl">{strings.nav.servers}</h1>
        <Button className={BUTTON_CLASS} render={<Link to="/servers/new" />}>
          <PlusIcon aria-hidden />
          {strings.servers.new}
        </Button>
      </div>
      {list.isPending ? (
        <Spinner className="size-6" />
      ) : list.isError ? (
        <Alert variant="error">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{strings.servers.loadFailed}</AlertTitle>
          <AlertAction>
            <Button variant="outline" className={BUTTON_CLASS} loading={list.isFetching} onClick={() => void list.refetch()}>
              {strings.servers.retry}
            </Button>
          </AlertAction>
        </Alert>
      ) : list.data.items.length === 0 ? (
        <p className="text-muted-foreground">{strings.empty.body}</p>
      ) : (
        <ServerList servers={list.data.items} />
      )}
    </div>
  )
}
