import { Link, createFileRoute } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/domains/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.domains) }] }),
  component: DomainsPage,
})

// shortcut: placeholder until Task 10 adds the list.
function DomainsPage() {
  return (
    <div className="flex flex-col items-start gap-4">
      <h1 className="font-bold text-2xl">{strings.nav.domains}</h1>
      <p className="text-muted-foreground">{strings.empty.body}</p>
      <Button className="h-11 sm:h-11" render={<Link to="/domains/new" />}>
        <PlusIcon aria-hidden />
        {strings.domains.new}
      </Button>
    </div>
  )
}
