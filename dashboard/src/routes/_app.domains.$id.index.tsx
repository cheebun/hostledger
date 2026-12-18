import { createFileRoute } from '@tanstack/react-router'
import { loadDomain } from '@/domains/api'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/domains/$id/')({
  loader: ({ context, params }) => loadDomain(context.queryClient, params.id),
  head: ({ loaderData }) => ({ meta: [{ title: strings.pageTitle(loaderData?.name ?? strings.nav.domains) }] }),
  component: DomainPage,
})

// shortcut: the form's Save target until Task 10 builds the detail page.
function DomainPage() {
  const domain = Route.useLoaderData()
  return <h1 className="font-bold text-2xl wrap-anywhere">{domain.name}</h1>
}
