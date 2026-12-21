import { useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { PencilIcon } from 'lucide-react'
import { DeleteButton } from '@/components/service/DeleteButton'
import { AttachCards, Card, Item, PriceCard, Terms } from '@/components/service/DetailCards'
import { BUTTON_CLASS } from '@/components/service/fields'
import { InactiveBadge } from '@/components/service/ServiceList'
import { Button } from '@/components/ui/button'
import { deleteMisc, loadMisc, onMiscChanged } from '@/misc/api'
import type { Misc } from '@/misc/schemas'
import { strings } from '@/strings'

const M = strings.misc
const S = strings.service

export const Route = createFileRoute('/_app/services/$id/')({
  loader: ({ context, params }) => loadMisc(context.queryClient, params.id),
  head: ({ loaderData }) => ({ meta: [{ title: strings.pageTitle(loaderData?.name ?? strings.nav.services) }] }),
  component: ServicePage,
})

function ServicePage() {
  const misc = Route.useLoaderData()

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="wrap-anywhere font-bold text-2xl">{misc.name}</h1>
        {!misc.active && <InactiveBadge />}
        <div className="flex flex-wrap gap-3">
          <Button
            variant="outline"
            className={BUTTON_CLASS}
            render={<Link to="/services/$id/edit" params={{ id: String(misc.id) }} />}
          >
            <PencilIcon aria-hidden />
            {S.editAction}
          </Button>
          <DeleteService misc={misc} />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title={M.sections.service}>
          <Terms>
            <Item term={M.provider}>{misc.provider?.name ?? M.none}</Item>
            <Item term={S.ownedSince}>{misc.owned_since}</Item>
          </Terms>
        </Card>

        <PriceCard item={misc} dueLabel={M.nextDue} />

        <AttachCards item={misc} />
      </div>
    </div>
  )
}

/** Delete behind an Alert Dialog; on success the list, with the service gone and the catalog counts refreshed. */
function DeleteService({ misc }: { misc: Misc }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return (
    <DeleteButton
      title={M.deleteTitle(misc.name)}
      body={M.deleteBody}
      failed={M.deleteFailed}
      remove={() => deleteMisc(misc.id)}
      onDeleted={async () => {
        // Drops the service from the cache at once; the refetch runs behind the navigation.
        void onMiscChanged(queryClient, misc.id)
        await navigate({ to: '/services' })
      }}
    />
  )
}
