import { useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { PencilIcon } from 'lucide-react'
import { DeleteButton } from '@/components/service/DeleteButton'
import { AttachCards, Card, Item, PriceCard, Terms, yesNo } from '@/components/service/DetailCards'
import { BUTTON_CLASS } from '@/components/service/fields'
import { Button } from '@/components/ui/button'
import { formatMoney } from '@/lib/money'
import { deleteServer, loadServer, onServersChanged } from '@/servers/api'
import { changeText, portText, sizeText } from '@/servers/format'
import type { Server } from '@/servers/schemas'
import { ServerFlags } from '@/servers/ServerList'
import { strings } from '@/strings'

const S = strings.servers

export const Route = createFileRoute('/_app/servers/$id/')({
  loader: ({ context, params }) => loadServer(context.queryClient, params.id),
  head: ({ loaderData }) => ({ meta: [{ title: strings.pageTitle(loaderData?.hostname ?? strings.nav.servers) }] }),
  component: ServerPage,
})

function ServerPage() {
  const server = Route.useLoaderData()
  const s = server

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="wrap-anywhere font-bold text-2xl">{s.hostname}</h1>
        <ServerFlags server={s} />
        <div className="flex flex-wrap gap-3">
          <Button
            variant="outline"
            className={BUTTON_CLASS}
            render={<Link to="/servers/$id/edit" params={{ id: String(s.id) }} />}
          >
            <PencilIcon aria-hidden />
            {S.editAction}
          </Button>
          <DeleteServer server={s} />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title={S.sections.server}>
          <Terms>
          <Item term={S.plan}>{s.plan}</Item>
          <Item term={S.provider}>{s.provider?.name}</Item>
          <Item term={S.location}>{s.location?.name}</Item>
          <Item term={S.os}>{s.os?.name}</Item>
          <Item term={S.virt}>{S.virts[s.virt]}</Item>
          <Item term={S.transferrable}>{yesNo(s.transferrable)}</Item>
          <Item term={S.ownedSince}>{s.owned_since}</Item>
          <Item term={S.showPublic}>{yesNo(s.show_public)}</Item>
          </Terms>
        </Card>

        <Card title={S.sections.specs}>
          <Terms>
          <Item term={S.cpuCores}>{s.cpu_cores}</Item>
          <Item term={S.cpuModel}>{s.cpu_model}</Item>
          <Item term={S.ram}>{s.ram_mb !== null && sizeText(s.ram_mb)}</Item>
          <Item term={S.disks}>
            {s.disks.length > 0 && (
              <ul>
                {s.disks.map((d, n) => (
                  // Disks have no id of their own; their order is the stored order.
                  <li key={n}>{`${sizeText(d.size_mb)} ${S.medias[d.media]}`}</li>
                ))}
              </ul>
            )}
          </Item>
          <Item term={S.bandwidth}>{s.bandwidth_mb === null ? S.unlimited : sizeText(s.bandwidth_mb)}</Item>
          <Item term={S.port}>{s.port_speed_mbps !== null && portText(s.port_speed_mbps)}</Item>
          <Item term={S.networkType}>{s.network_type && S.networkTypes[s.network_type]}</Item>
          </Terms>
        </Card>

        <PriceCard item={s} dueLabel={S.nextDue}>
          <Item term={S.initial}>
            {s.initial_price_cents !== null && s.initial_currency && (
              <span className="flex flex-col gap-1">
                <span>{formatMoney(s.initial_price_cents, s.initial_currency)}</span>
                {s.initial_change_bp !== null && (
                  <span className="text-muted-foreground text-sm">{changeText(s.initial_change_bp)}</span>
                )}
              </span>
            )}
          </Item>
        </PriceCard>

        <AttachCards item={s} />
      </div>
    </div>
  )
}

/** Delete behind an Alert Dialog; on success the list, with the server gone and the catalog counts refreshed. */
function DeleteServer({ server }: { server: Server }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return (
    <DeleteButton
      title={S.deleteTitle(server.hostname)}
      body={S.deleteBody}
      failed={S.deleteFailed}
      remove={() => deleteServer(server.id)}
      onDeleted={async () => {
        // Drops the server from the cache at once; the refetch runs behind the navigation.
        void onServersChanged(queryClient, server.id)
        await navigate({ to: '/servers' })
      }}
    />
  )
}
