import { createFileRoute } from '@tanstack/react-router'
import { MiscForm } from '@/misc/MiscForm'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/services/new')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.misc.new) }] }),
  component: NewServicePage,
})

function NewServicePage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.misc.new}</h1>
      <MiscForm />
    </div>
  )
}
