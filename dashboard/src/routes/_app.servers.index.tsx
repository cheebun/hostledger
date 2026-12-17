import { Link, createFileRoute } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/servers/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.servers) }] }),
  component: ServersPage,
})

function ServersPage() {
  return (
    <div className="flex flex-col items-start gap-4">
      <h1 className="font-bold text-2xl">{strings.nav.servers}</h1>
      <p className="text-muted-foreground">{strings.empty.body}</p>
      <Button className="h-11 sm:h-11" render={<Link to="/servers/new" />}>
        <PlusIcon aria-hidden />
        {strings.servers.new}
      </Button>
    </div>
  )
}
