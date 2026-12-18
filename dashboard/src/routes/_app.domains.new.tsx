import { createFileRoute } from '@tanstack/react-router'
import { DomainForm } from '@/domains/DomainForm'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/domains/new')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.domains.new) }] }),
  component: NewDomainPage,
})

function NewDomainPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.domains.new}</h1>
      <DomainForm />
    </div>
  )
}
