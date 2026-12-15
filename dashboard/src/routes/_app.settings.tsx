import { createFileRoute } from '@tanstack/react-router'
import { RatesCard } from '@/rates/RatesCard'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/settings')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.nav.settings) }] }),
  component: SettingsPage,
})

function SettingsPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.nav.settings}</h1>
      <RatesCard />
    </div>
  )
}
