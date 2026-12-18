import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { BUTTON_CLASS } from '@/components/service/fields'
import { SimpleList } from '@/components/service/SimpleList'
import { Button } from '@/components/ui/button'
import { domainsQuery } from '@/domains/api'
import { strings } from '@/strings'

const D = strings.domains

export const Route = createFileRoute('/_app/domains/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.domains) }] }),
  component: DomainsPage,
})

function DomainsPage() {
  const list = useQuery(domainsQuery)
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.nav.domains}</h1>
      <div className="flex">
        <Button className={BUTTON_CLASS} render={<Link to="/domains/new" />}>
          <PlusIcon aria-hidden />
          {D.new}
        </Button>
      </div>
      <SimpleList
        list={list}
        to="/domains/$id"
        provider={{
          label: D.registrar,
          of(domain) {
            return domain.registrar.name
          },
        }}
        due={{ label: D.expires, on: D.expiresOn }}
        loadFailed={D.loadFailed}
      />
    </div>
  )
}
