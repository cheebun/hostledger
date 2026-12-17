import { createFileRoute, notFound } from '@tanstack/react-router'
import { ApiError } from '@/api/client'
import { serverQuery } from '@/servers/api'
import { ServerForm } from '@/servers/ServerForm'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/servers/$id/edit')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.servers.edit) }] }),
  loader: async ({ context, params }) => {
    const id = Number(params.id)
    if (!/^\d+$/.test(params.id) || !Number.isSafeInteger(id)) throw notFound()
    try {
      return await context.queryClient.fetchQuery(serverQuery(id))
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) throw notFound()
      throw e
    }
  },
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
