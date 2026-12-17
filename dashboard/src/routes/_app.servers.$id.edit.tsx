import { createFileRoute } from '@tanstack/react-router'
import { loadServer } from '@/servers/api'
import { ServerForm } from '@/servers/ServerForm'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/servers/$id/edit')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.servers.edit) }] }),
  loader: ({ context, params }) => loadServer(context.queryClient, params.id),
  component: EditServerPage,
})

function EditServerPage() {
  const server = Route.useLoaderData()
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.servers.edit}</h1>
      {/* Keyed: another server's edit page starts from its own values. */}
      <ServerForm key={server.id} server={server} />
    </div>
  )
}
