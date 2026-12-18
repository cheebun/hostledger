import { useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCanGoBack, useNavigate, useRouter } from '@tanstack/react-router'
import { CircleAlertIcon } from 'lucide-react'
import { ApiError } from '@/api/client'
import { CatalogPicker } from '@/components/catalog/CatalogPicker'
import { SWITCH_CLASS } from '@/components/price/AutoRenewSwitch'
import { AttachSection } from '@/components/service/AttachSection'
import { BUTTON_CLASS, Section, TextField } from '@/components/service/fields'
import { focusFirstInvalid, unplacedErrors } from '@/components/service/form'
import { PriceSection } from '@/components/service/PriceSection'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { strings } from '@/strings'
import { createDomain, domainQuery, onDomainsChanged, updateDomain, type DomainRequest } from './api'
import {
  checkDomainName,
  clearErrors,
  defaultValues,
  formErrors,
  NAMESERVERS,
  toForm,
  toRequest,
  type DomainFormValues,
  type FormErrors,
} from './form'
import type { Domain } from './schemas'

const D = strings.domains
const SV = strings.service

/** Form paths of the domain's own inputs (the shared sections place theirs); a `422` key outside both goes into the
 * alert. */
const PLACED = /^(name|registrar|ns[123]|active|owned_since)$/

/** Name and nameserver inputs: typed as written, checked with the core's rules on blur. */
const NAME_INPUT = { type: 'text', autoCapitalize: 'none', spellCheck: false } as const

/**
 * The create (no `domain`) and edit form, saved in one request; laid out and validated like the server form. Save goes
 * to the domain's detail page.
 */
export function DomainForm({ domain }: { domain?: Domain }) {
  const [values, setValues] = useState(() => (domain ? toForm(domain) : defaultValues()))
  const [errors, setErrors] = useState<FormErrors>({})
  const [failure, setFailure] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  function set(patch: Partial<DomainFormValues>) {
    setValues((v) => ({ ...v, ...patch }))
    setErrors((e) => clearErrors(e, Object.keys(patch)))
  }
  function toDetail(id: number) {
    return navigate({ to: '/domains/$id', params: { id: String(id) } })
  }

  /** A filled name the core would refuse shows why as soon as the input is left. */
  function checkOnBlur(key: 'name' | (typeof NAMESERVERS)[number]) {
    const text = values[key]
    if (text.trim() === '') return
    const checked = checkDomainName(text)
    if (!checked.ok) setErrors((e) => ({ ...e, [key]: checked.error }))
  }

  function show(found: FormErrors) {
    const unplaced = unplacedErrors(found, PLACED)
    flushSync(() => {
      setErrors(found)
      setFailure(unplaced ? D.saveFailed(unplaced) : '')
    })
    focusFirstInvalid(formRef.current)
  }

  const save = useMutation({
    mutationFn: (body: DomainRequest) => (domain ? updateDomain(domain.id, body) : createDomain(body)),
    onSuccess: (saved) => {
      queryClient.setQueryData(domainQuery(saved.id).queryKey, saved)
      void onDomainsChanged(queryClient)
      void toDetail(saved.id)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 422 && e.fields) show(formErrors(e.fields))
      else setFailure(D.saveFailed(e instanceof ApiError ? e.message : strings.api.unexpected))
    },
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    if (save.isPending) return
    const request = toRequest(values)
    if (!request.ok) return show(request.errors)
    // The typed IP becomes a chip, so a `422` on it (`ips.N`) finds its address.
    if (values.ip_text.trim() !== '') set({ ips: request.body.ips, ip_text: '' })
    setErrors({})
    setFailure('')
    save.mutate(request.body)
  }

  function cancel() {
    if (canGoBack) router.history.back()
    else if (domain) void toDetail(domain.id)
    else void navigate({ to: '/domains' })
  }

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
      <Section title={D.sections.domain}>
        <TextField
          label={D.name}
          value={values.name}
          onChange={(name) => set({ name })}
          onBlur={() => checkOnBlur('name')}
          error={errors.name}
          {...NAME_INPUT}
        />
        <CatalogPicker
          kind="providers"
          label={D.registrar}
          value={values.registrar}
          onChange={(registrar) => set({ registrar })}
          error={errors.registrar}
        />
        {NAMESERVERS.map((key, n) => (
          <TextField
            key={key}
            label={D.nameserver(n + 1)}
            value={values[key]}
            onChange={(text) => set({ [key]: text })}
            onBlur={() => checkOnBlur(key)}
            error={errors[key]}
            {...NAME_INPUT}
          />
        ))}
      </Section>

      <PriceSection values={values} errors={errors} set={set} dueLabel={D.expires} />

      <Section title={D.sections.status}>
        <Field>
          <FieldLabel className="cursor-pointer">
            <Switch
              checked={values.active}
              onCheckedChange={(active) => set({ active })}
              className={SWITCH_CLASS}
            />
            {SV.active}
          </FieldLabel>
        </Field>
        <TextField
          label={SV.ownedSince}
          type="date"
          value={values.owned_since}
          onChange={(owned_since) => set({ owned_since })}
          error={errors.owned_since}
        />
      </Section>

      <AttachSection
        values={values}
        errors={errors}
        set={set}
        onIpInvalid={(ip_text) => setErrors((e) => ({ ...e, ip_text }))}
      />

      <div className="flex flex-col gap-4 lg:col-span-2">
        {failure && (
          <Alert variant="error">
            <CircleAlertIcon aria-hidden />
            <AlertTitle>{failure}</AlertTitle>
          </Alert>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" className={BUTTON_CLASS} loading={save.isPending}>
            {SV.save}
          </Button>
          <Button variant="outline" className={BUTTON_CLASS} onClick={cancel}>
            {SV.cancel}
          </Button>
        </div>
      </div>
    </form>
  )
}
