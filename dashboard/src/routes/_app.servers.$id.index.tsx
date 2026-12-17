import { useId, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { PencilIcon, Trash2Icon } from 'lucide-react'
import { ApiError } from '@/api/client'
import { DiscountBadge } from '@/components/price/DiscountBadge'
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { formatMoney } from '@/lib/money'
import { deleteServer, loadServer, onServersChanged } from '@/servers/api'
import { changeText, portText, sizeText } from '@/servers/format'
import type { Server } from '@/servers/schemas'
import { ServerFlags, priceText } from '@/servers/ServerList'
import { strings } from '@/strings'

const S = strings.servers
const P = strings.price

export const Route = createFileRoute('/_app/servers/$id/')({
  loader: ({ context, params }) => loadServer(context.queryClient, params.id),
  head: ({ loaderData }) => ({ meta: [{ title: strings.pageTitle(loaderData?.hostname ?? strings.nav.servers) }] }),
  component: ServerPage,
})

const BUTTON_CLASS = 'h-11 sm:h-11'

function ServerPage() {
  const server = Route.useLoaderData()
  const s = server
  const yesNo = (on: boolean) => (on ? S.yes : S.no)
  const recurring = s.term !== 'one_time'
  const converted = (cents: number | null) => (cents === null ? S.notConverted : formatMoney(cents, s.display_currency))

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

        <Card title={S.sections.price}>
          <Terms>
          <Item term={P.amount}>{priceText(s)}</Item>
          {recurring && <Item term={S.monthly}>{converted(s.monthly_cents)}</Item>}
          {recurring && <Item term={S.yearly}>{converted(s.yearly_cents)}</Item>}
          <Item term={S.nextDue}>{s.next_due_date}</Item>
          {recurring && <Item term={P.autoRenew}>{yesNo(s.auto_renew)}</Item>}
          <Item term={P.original}>
            {s.original_price_cents !== null && s.original_currency && s.original_term && (
              <span className="flex flex-col gap-1">
                <span>
                  {S.priceTerm(formatMoney(s.original_price_cents, s.original_currency), P.terms[s.original_term])}
                </span>
                {s.discount && <DiscountBadge discount={s.discount} currency={s.display_currency} />}
              </span>
            )}
          </Item>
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
          </Terms>
        </Card>

        <Card title={S.labels}>
          {s.labels.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {s.labels.map((l) => (
                <li key={l.id} className="min-w-0 wrap-anywhere rounded-sm border px-2 py-0.5 text-sm">
                  {l.name}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground text-sm">{S.noLabels}</p>
          )}
        </Card>

        <Card title={S.ips}>
          {s.ips.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {s.ips.map((ip) => (
                <li key={ip} className="wrap-anywhere font-mono text-sm">
                  {ip}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground text-sm">{S.noIps}</p>
          )}
        </Card>

        <Card title={S.notes} wide>
          {/* Text, never HTML; pre-wrap keeps the line breaks. */}
          {s.notes ? (
            <p className="wrap-anywhere whitespace-pre-wrap text-sm">{s.notes}</p>
          ) : (
            <p className="text-muted-foreground text-sm">{S.noNotes}</p>
          )}
        </Card>
      </div>
    </div>
  )
}

function Card({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  const id = useId()
  return (
    <section
      aria-labelledby={id}
      className={`flex min-w-0 flex-col gap-3 rounded-xl border p-4 ${wide ? 'md:col-span-2' : ''}`}
    >
      <h2 id={id} className="font-semibold text-lg">
        {title}
      </h2>
      {children}
    </section>
  )
}

const Terms = ({ children }: { children: ReactNode }) => (
  <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)]">{children}</dl>
)

/** A term and its value; an empty value shows "Not set". */
function Item({ term, children }: { term: string; children: ReactNode }) {
  const empty = children === null || children === undefined || children === false || children === ''
  return (
    <div className="contents">
      <dt className="text-muted-foreground text-sm">{term}</dt>
      <dd className="min-w-0 wrap-anywhere text-sm">{empty ? S.notSet : children}</dd>
    </div>
  )
}

/** Delete behind an Alert Dialog; on success the list, with the server gone and the catalog counts refreshed. */
function DeleteServer({ server }: { server: Server }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const remove = useMutation({
    mutationFn: () => deleteServer(server.id),
    onSuccess: async () => {
      // Drops the server from the cache at once; the refetch runs behind the navigation.
      void onServersChanged(queryClient, server.id)
      await navigate({ to: '/servers' })
    },
  })
  const error = remove.error && S.deleteFailed(remove.error instanceof ApiError ? remove.error.message : strings.api.unexpected)

  return (
    <AlertDialog onOpenChange={(open) => open && remove.reset()}>
      <AlertDialogTrigger render={<Button variant="destructive-outline" className={BUTTON_CLASS} />}>
        <Trash2Icon aria-hidden />
        {S.delete}
      </AlertDialogTrigger>
      {/* On success the page is gone; the list takes focus as any navigation does. */}
      <AlertDialogPopup finalFocus={!remove.isSuccess}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere leading-tight">{S.deleteTitle(server.hostname)}</AlertDialogTitle>
          <AlertDialogDescription>{S.deleteBody}</AlertDialogDescription>
          {error && (
            <p role="alert" className="text-destructive-foreground text-sm">
              {error}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" className={BUTTON_CLASS} />}>{S.cancel}</AlertDialogClose>
          <Button variant="destructive" className={BUTTON_CLASS} loading={remove.isPending} onClick={() => remove.mutate()}>
            {S.delete}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  )
}
