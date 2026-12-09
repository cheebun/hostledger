import { createFileRoute } from '@tanstack/react-router'
import { EmptyState } from '@/components/layout/EmptyState'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/services')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.services) }] }),
  component: ServicesPage,
})

function ServicesPage() {
  return <EmptyState title={strings.nav.services} />
}
