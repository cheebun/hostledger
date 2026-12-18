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
import { createMisc, miscQuery, onMiscChanged, updateMisc, type MiscRequest } from './api'
import { clearErrors, defaultValues, formErrors, toForm, toRequest, type FormErrors, type MiscFormValues } from './form'
import type { Misc } from './schemas'

const M = strings.misc
const SV = strings.service

/** Form paths of the service's own inputs (the shared sections place theirs); a `422` key outside both goes into the
 * alert. */
const PLACED = /^(name|provider|active|owned_since)$/

/**
 * The create (no `misc`) and edit form, saved in one request; laid out and validated like the domain form. The
 * provider is optional ("No provider"). Save goes to the service's detail page.
 */
export function MiscForm({ misc }: { misc?: Misc }) {
  const [values, setValues] = useState(() => (misc ? toForm(misc) : defaultValues()))
  const [errors, setErrors] = useState<FormErrors>({})
  const [failure, setFailure] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  function set(patch: Partial<MiscFormValues>) {
    setValues((v) => ({ ...v, ...patch }))
    setErrors((e) => clearErrors(e, Object.keys(patch)))
  }
  function toDetail(id: number) {
    return navigate({ to: '/services/$id', params: { id: String(id) } })
  }

  function show(found: FormErrors) {
    const unplaced = unplacedErrors(found, PLACED)
    flushSync(() => {
      setErrors(found)
      setFailure(unplaced ? M.saveFailed(unplaced) : '')
    })
    focusFirstInvalid(formRef.current)
  }

  const save = useMutation({
    mutationFn: (body: MiscRequest) => (misc ? updateMisc(misc.id, body) : createMisc(body)),
    onSuccess: (saved) => {
      queryClient.setQueryData(miscQuery(saved.id).queryKey, saved)
      void onMiscChanged(queryClient)
      void toDetail(saved.id)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 422 && e.fields) show(formErrors(e.fields))
      else setFailure(M.saveFailed(e instanceof ApiError ? e.message : strings.api.unexpected))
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
    else if (misc) void toDetail(misc.id)
    else void navigate({ to: '/services' })
  }

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
      <Section title={M.sections.service}>
        <TextField label={SV.name} value={values.name} onChange={(name) => set({ name })} error={errors.name} />
        <CatalogPicker
          kind="providers"
          label={M.provider}
          value={values.provider}
          onChange={(provider) => set({ provider })}
          none={M.noProvider}
          error={errors.provider}
        />
      </Section>

      <PriceSection values={values} errors={errors} set={set} dueLabel={M.nextDue} />

      <Section title={M.sections.status}>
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
