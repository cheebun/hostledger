import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import type { CatalogRef } from '@/catalogs/picker'
import { CatalogPicker } from '@/components/catalog/CatalogPicker'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/servers/new')({
  head: () => ({ meta: [{ title: strings.pageTitle(strings.servers.new) }] }),
  component: NewServerPage,
})

const S = strings.servers
// 44 px touch targets at every width; the coss Input sizes its inner <input>.
const INPUT_CLASS = '*:data-[slot=input]:h-11 *:data-[slot=input]:leading-11'

// shortcut: Server and Labels sections only, no save; the full form replaces this page body (servers Task 7).
function NewServerPage() {
  const [hostname, setHostname] = useState('')
  const [provider, setProvider] = useState<CatalogRef | null>(null)
  const [location, setLocation] = useState<CatalogRef | null>(null)
  const [os, setOs] = useState<CatalogRef | null>(null)
  const [labels, setLabels] = useState<CatalogRef[]>([])

  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{S.new}</h1>
      <section aria-labelledby="server-section" className="flex flex-col gap-4">
        <h2 id="server-section" className="font-semibold text-lg">
          {S.sections.server}
        </h2>
        <Field>
          <FieldLabel>{S.hostname}</FieldLabel>
          <Input
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={INPUT_CLASS}
          />
        </Field>
        <CatalogPicker kind="providers" label={S.provider} value={provider} onChange={setProvider} />
        <CatalogPicker kind="locations" label={S.location} value={location} onChange={setLocation} />
        <CatalogPicker kind="os" label={S.os} value={os} onChange={setOs} />
      </section>
      <section aria-labelledby="labels-section" className="flex flex-col gap-4">
        <h2 id="labels-section" className="font-semibold text-lg">
          {S.sections.labels}
        </h2>
        <CatalogPicker kind="labels" label={S.labels} multiple value={labels} onChange={setLabels} />
      </section>
    </div>
  )
}
