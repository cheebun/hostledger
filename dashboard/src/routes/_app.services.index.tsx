import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { BUTTON_CLASS } from '@/components/service/fields'
import { SimpleList } from '@/components/service/SimpleList'
import { Button } from '@/components/ui/button'
import { miscListQuery } from '@/misc/api'
import { strings } from '@/strings'

const M = strings.misc

export const Route = createFileRoute('/_app/services/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.services) }] }),
  component: ServicesPage,
})

function ServicesPage() {
  const list = useQuery(miscListQuery)
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.nav.services}</h1>
      <div className="flex">
        <Button className={BUTTON_CLASS} render={<Link to="/services/new" />}>
          <PlusIcon aria-hidden />
          {M.new}
        </Button>
      </div>
      <SimpleList
        list={list}
        to="/services/$id"
        provider={{
          label: M.provider,
          of(misc) {
            return misc.provider?.name ?? M.none
          },
        }}
        due={{ label: M.nextDue, on: M.nextDueOn }}
        loadFailed={M.loadFailed}
      />
    </div>
  )
}
