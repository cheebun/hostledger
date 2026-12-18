import { createFileRoute } from '@tanstack/react-router'
import { loadMisc } from '@/misc/api'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/services/$id/')({
  loader: ({ context, params }) => loadMisc(context.queryClient, params.id),
  head: ({ loaderData }) => ({ meta: [{ title: strings.pageTitle(loaderData?.name ?? strings.nav.services) }] }),
  component: ServicePage,
})

// shortcut: the form's Save target until Task 12 builds the detail page.
function ServicePage() {
  const misc = Route.useLoaderData()
  return <h1 className="font-bold text-2xl wrap-anywhere">{misc.name}</h1>
}
