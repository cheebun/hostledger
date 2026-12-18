import { Link, createFileRoute } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/services/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.services) }] }),
  component: ServicesPage,
})

// shortcut: placeholder until Task 12 adds the list.
function ServicesPage() {
  return (
    <div className="flex flex-col items-start gap-4">
      <h1 className="font-bold text-2xl">{strings.nav.services}</h1>
      <p className="text-muted-foreground">{strings.empty.body}</p>
      <Button className="h-11 sm:h-11" render={<Link to="/services/new" />}>
        <PlusIcon aria-hidden />
        {strings.misc.new}
      </Button>
    </div>
  )
}
