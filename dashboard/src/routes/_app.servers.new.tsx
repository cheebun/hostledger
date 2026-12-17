import { createFileRoute } from '@tanstack/react-router'
import { ServerForm } from '@/servers/ServerForm'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/servers/new')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.servers.new) }] }),
  component: NewServerPage,
})

function NewServerPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{strings.servers.new}</h1>
      <ServerForm />
    </div>
  )
}
