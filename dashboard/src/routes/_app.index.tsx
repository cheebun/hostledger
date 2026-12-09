import { createFileRoute } from '@tanstack/react-router'
import { EmptyState } from '@/components/layout/EmptyState'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.dashboard) }] }),
  component: DashboardPage,
})

function DashboardPage() {
  return <EmptyState title={strings.nav.dashboard} />
}
