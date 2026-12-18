import { createFileRoute } from '@tanstack/react-router'
import { loadMisc } from '@/misc/api'
import { MiscForm } from '@/misc/MiscForm'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/services/$id/edit')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.misc.edit) }] }),
  loader: ({ context, params }) => loadMisc(context.queryClient, params.id),
  component: EditServicePage,
})

function EditServicePage() {
  const misc = Route.useLoaderData()
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.misc.edit}</h1>
      {/* Keyed: another service's edit page starts from its own values. */}
      <MiscForm key={misc.id} misc={misc} />
    </div>
  )
}
