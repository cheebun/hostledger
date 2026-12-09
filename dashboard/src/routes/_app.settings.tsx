import { createFileRoute } from '@tanstack/react-router'
import { EmptyState } from '@/components/layout/EmptyState'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/settings')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.settings) }] }),
  component: SettingsPage,
})

function SettingsPage() {
  return <EmptyState title={strings.nav.settings} />
}
