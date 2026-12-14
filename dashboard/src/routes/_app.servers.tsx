import { createFileRoute } from '@tanstack/react-router'
import { EmptyState } from '@/components/layout/EmptyState'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/servers')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.servers) }] }),
  component: ServersPage,
})

function ServersPage() {
  return <EmptyState title={strings.nav.servers} />
}
