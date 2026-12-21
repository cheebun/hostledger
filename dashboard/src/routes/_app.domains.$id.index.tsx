import { useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { PencilIcon } from 'lucide-react'
import { DeleteButton } from '@/components/service/DeleteButton'
import { AttachCards, Card, Item, PriceCard, Terms } from '@/components/service/DetailCards'
import { BUTTON_CLASS } from '@/components/service/fields'
import { InactiveBadge } from '@/components/service/ServiceList'
import { Button } from '@/components/ui/button'
import { deleteDomain, loadDomain, onDomainsChanged } from '@/domains/api'
import type { Domain } from '@/domains/schemas'
import { strings } from '@/strings'

const D = strings.domains
const S = strings.service

export const Route = createFileRoute('/_app/domains/$id/')({
  loader: ({ context, params }) => loadDomain(context.queryClient, params.id),
  head: ({ loaderData }) => ({ meta: [{ title: strings.pageTitle(loaderData?.name ?? strings.nav.domains) }] }),
  component: DomainPage,
})

function DomainPage() {
  const d = Route.useLoaderData()
  const nameservers = [d.ns1, d.ns2, d.ns3].filter((ns) => ns !== null)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="wrap-anywhere font-bold text-2xl">{d.name}</h1>
        {!d.active && <InactiveBadge />}
        <div className="flex flex-wrap gap-3">
          <Button
            variant="outline"
            className={BUTTON_CLASS}
            render={<Link to="/domains/$id/edit" params={{ id: String(d.id) }} />}
          >
            <PencilIcon aria-hidden />
            {S.editAction}
          </Button>
          <DeleteDomain domain={d} />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title={D.sections.domain}>
          <Terms>
            <Item term={D.registrar}>{d.registrar.name}</Item>
            <Item term={D.nameservers}>
              {nameservers.length > 0 && (
                <ul>
                  {nameservers.map((ns, n) => (
                    // Two nameservers may be equal; their slot is the key.
                    <li key={n}>{ns}</li>
                  ))}
                </ul>
              )}
            </Item>
            <Item term={S.ownedSince}>{d.owned_since}</Item>
          </Terms>
        </Card>

        <PriceCard item={d} dueLabel={D.expires} />

        <AttachCards item={d} />
      </div>
    </div>
  )
}

/** Delete behind an Alert Dialog; on success the list, with the domain gone and the catalog counts refreshed. */
function DeleteDomain({ domain }: { domain: Domain }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return (
    <DeleteButton
      title={D.deleteTitle(domain.name)}
      body={D.deleteBody}
      failed={D.deleteFailed}
      remove={() => deleteDomain(domain.id)}
      onDeleted={async () => {
        // Drops the domain from the cache at once; the refetch runs behind the navigation.
        void onDomainsChanged(queryClient, domain.id)
        await navigate({ to: '/domains' })
      }}
    />
  )
}
