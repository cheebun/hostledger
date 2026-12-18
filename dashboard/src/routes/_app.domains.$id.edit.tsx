import { createFileRoute } from '@tanstack/react-router'
import { loadDomain } from '@/domains/api'
import { DomainForm } from '@/domains/DomainForm'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/domains/$id/edit')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.domains.edit) }] }),
  loader: ({ context, params }) => loadDomain(context.queryClient, params.id),
  component: EditDomainPage,
})

function EditDomainPage() {
  const domain = Route.useLoaderData()
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.domains.edit}</h1>
      {/* Keyed: another domain's edit page starts from its own values. */}
      <DomainForm key={domain.id} domain={domain} />
    </div>
  )
}
