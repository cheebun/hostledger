import { createFileRoute } from '@tanstack/react-router'
import { EmptyState } from '@/components/layout/EmptyState'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/domains')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.domains) }] }),
  component: DomainsPage,
})

function DomainsPage() {
  return <EmptyState title={strings.nav.domains} />
}
