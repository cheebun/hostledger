import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCanGoBack, useNavigate, useRouter } from '@tanstack/react-router'
import { CircleAlertIcon, PlusIcon, XIcon } from 'lucide-react'
import { ApiError } from '@/api/client'
import { CatalogPicker } from '@/components/catalog/CatalogPicker'
import { AutoRenewSwitch, SWITCH_CLASS } from '@/components/price/AutoRenewSwitch'
import { OriginalPriceField } from '@/components/price/OriginalPriceField'
import { PriceField, type PriceErrors } from '@/components/price/PriceField'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input, type InputProps } from '@/components/ui/input'
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { formatMoney, parseAmount } from '@/lib/money'
import { currenciesQuery } from '@/rates/api'
import { strings } from '@/strings'
import { createServer, onServersChanged, serverQuery, updateServer, type ServerRequest } from './api'
import {
  applyFlash,
  checkIp,
  clearErrors,
  defaultValues,
  formErrors,
  newDisk,
  SIZE_UNITS,
  toForm,
  toRequest,
  type DiskInput,
  type FormErrors,
  type InitialPriceInput,
  type ServerFormValues,
  type SizeInput,
} from './form'
import { MEDIA, NETWORK_TYPES, VIRT, type Server } from './schemas'

const S = strings.servers

// 44 px targets at every width (the coss defaults are 28–36 px).
const INPUT_CLASS = '*:data-[slot=input]:h-11 *:data-[slot=input]:leading-11'
const TRIGGER_CLASS = 'min-h-11 w-full min-w-0 sm:min-h-11'
const ITEM_CLASS = 'min-h-11 sm:min-h-11'
const BUTTON_CLASS = 'h-11 sm:h-11'
const LEGEND_CLASS = 'mb-2 font-medium text-base/4.5 sm:text-sm/4'

type Item<T extends string> = { value: T; label: string }
const VIRT_ITEMS = VIRT.map((value) => ({ value, label: S.virts[value] }))
const NETWORK_ITEMS: Item<ServerFormValues['network_type']>[] = [
  { value: '', label: S.notSet },
  ...NETWORK_TYPES.map((value) => ({ value, label: S.networkTypes[value] })),
]
const MEDIA_ITEMS = MEDIA.map((value) => ({ value, label: S.medias[value] }))
const UNIT_ITEMS = SIZE_UNITS.map((value) => ({ value, label: value }))

/** Form paths that have a place in the form; a `422` key outside these goes into the alert. */
const PLACED =
  /^(hostname|plan|provider|location|os|virt|cpu_cores|cpu_model|ram|bandwidth|port_speed_mbps|network_type|disks(\.\d+\.(size|media))?|(price|original)\.(amount|currency|term)|initial\.(amount|currency)|next_due_date|owned_since|labels|ips(\.\d+)?|ip_text|notes)$/

/**
 * The create (no `server`) and edit form, saved in one request. Sections in the spec's order, two columns from `lg`.
 * Errors, from the form's own checks or a `422`, sit under their fields and the first invalid control gets focus;
 * any other failure shows an alert above the buttons. Save goes to the server's detail page.
 */
export function ServerForm({ server }: { server?: Server }) {
  const mode = server ? 'update' : 'create'
  const [values, setValues] = useState(() => (server ? toForm(server) : defaultValues()))
  const [errors, setErrors] = useState<FormErrors>({})
  const [failure, setFailure] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const set = (patch: Partial<ServerFormValues>) => {
    setValues((v) => ({ ...v, ...patch }))
    setErrors((e) => clearErrors(e, Object.keys(patch)))
  }
  const toDetail = (id: number) => navigate({ to: '/servers/$id', params: { id: String(id) } })

  function show(found: FormErrors) {
    const unplaced = Object.entries(found).filter(([key]) => !PLACED.test(key))
    flushSync(() => {
      setErrors(found)
      setFailure(unplaced.length > 0 ? S.saveFailed(unplaced.map(([k, m]) => `${k} ${m}`).join(', ')) : '')
    })
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }

  const save = useMutation({
    mutationFn: (body: ServerRequest) => (server ? updateServer(server.id, body) : createServer(body)),
    onSuccess: (saved) => {
      queryClient.setQueryData(serverQuery(saved.id).queryKey, saved)
      void onServersChanged(queryClient)
      void toDetail(saved.id)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 422 && e.fields) show(formErrors(e.fields))
      else setFailure(S.saveFailed(e instanceof ApiError ? e.message : strings.api.unexpected))
    },
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    if (save.isPending) return
    const request = toRequest(values, mode)
    if (!request.ok) return show(request.errors)
    // The typed IP becomes a chip, so a `422` on it (`ips.N`) finds its address.
    if (values.ip_text.trim() !== '') set({ ips: request.body.ips, ip_text: '' })
    setErrors({})
    setFailure('')
    save.mutate(request.body)
  }

  function cancel() {
    if (canGoBack) router.history.back()
    else if (server) void toDetail(server.id)
    else void navigate({ to: '/servers' })
  }

  const priceErrors = (prefix: string): PriceErrors => ({
    amount: errors[`${prefix}.amount`],
    currency: errors[`${prefix}.currency`],
    term: errors[`${prefix}.term`],
  })
  const ipErrors = Object.entries(errors)
    .filter(([key]) => /^ips(\.\d+)?$/.test(key))
    .map(([key, message]) => (key === 'ips' ? message : `${values.ips[Number(key.slice(4))] ?? key}: ${message}`))

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
      <Section title={S.sections.server}>
        <TextField
          label={S.hostname}
          value={values.hostname}
          onChange={(hostname) => set({ hostname })}
          error={errors.hostname}
        />
        <TextField label={S.plan} value={values.plan} onChange={(plan) => set({ plan })} error={errors.plan} />
        <CatalogPicker
          kind="providers"
          label={S.provider}
          value={values.provider}
          onChange={(provider) => set({ provider })}
          error={errors.provider}
        />
        <CatalogPicker
          kind="locations"
          label={S.location}
          value={values.location}
          onChange={(location) => set({ location })}
          error={errors.location}
        />
        <CatalogPicker kind="os" label={S.os} value={values.os} onChange={(os) => set({ os })} error={errors.os} />
        <Choice
          label={S.virt}
          value={values.virt}
          items={VIRT_ITEMS}
          onChange={(virt) => set({ virt })}
          error={errors.virt}
        />
      </Section>

      <Section title={S.sections.specs}>
        <div className="grid w-full gap-4 sm:grid-cols-[8rem_minmax(0,1fr)]">
          <TextField
            label={S.cpuCores}
            value={values.cpu_cores}
            onChange={(cpu_cores) => set({ cpu_cores })}
            error={errors.cpu_cores}
            inputMode="numeric"
          />
          <TextField
            label={S.cpuModel}
            value={values.cpu_model}
            onChange={(cpu_model) => set({ cpu_model })}
            error={errors.cpu_model}
          />
        </div>
        <SizeField label={S.ram} value={values.ram} onChange={(ram) => set({ ram })} error={errors.ram} />
        <Disks disks={values.disks} onChange={(disks) => set({ disks })} errors={errors} />
        <SizeField
          label={S.bandwidth}
          value={values.bandwidth}
          onChange={(bandwidth) => set({ bandwidth })}
          error={errors.bandwidth}
          placeholder={S.unlimited}
        />
        <div className="grid w-full gap-4 sm:grid-cols-2">
          <TextField
            label={S.portSpeed}
            value={values.port_speed_mbps}
            onChange={(port_speed_mbps) => set({ port_speed_mbps })}
            error={errors.port_speed_mbps}
            inputMode="numeric"
          />
          <Choice
            label={S.networkType}
            value={values.network_type}
            items={NETWORK_ITEMS}
            onChange={(network_type) => set({ network_type })}
            error={errors.network_type}
          />
        </div>
      </Section>

      <Section title={S.sections.price}>
        <PriceField value={values.price} onChange={(price) => set({ price })} errors={priceErrors('price')} />
        <AutoRenewSwitch
          term={values.price.term}
          checked={values.auto_renew}
          onCheckedChange={(auto_renew) => set({ auto_renew })}
        />
        <TextField
          label={S.nextDue}
          type="date"
          value={values.next_due_date}
          onChange={(next_due_date) => set({ next_due_date })}
          error={errors.next_due_date}
        />
        <OriginalPriceField
          value={values.original}
          onChange={(original) => set({ original })}
          errors={priceErrors('original')}
        />
        {server && (
          <InitialPrice
            value={values.initial}
            onChange={(initial) => set({ initial })}
            errors={{ amount: errors['initial.amount'], currency: errors['initial.currency'] }}
          />
        )}
      </Section>

      <Section title={S.sections.status}>
        <Flag label={S.active} checked={values.active} onChange={(active) => set({ active })} />
        <Flag label={S.keep} checked={values.keep} onChange={(keep) => set({ keep })} />
        <Flag
          label={S.promo}
          checked={values.promo}
          onChange={(promo) => set({ promo })}
          disabled={values.flash}
          hint={values.flash ? S.promoLocked : undefined}
        />
        <Flag label={S.flash} checked={values.flash} onChange={(flash) => setValues((v) => applyFlash(v, flash))} />
        <Flag
          label={S.transferrable}
          checked={values.transferrable}
          onChange={(transferrable) => set({ transferrable })}
        />
        <TextField
          label={S.ownedSince}
          type="date"
          value={values.owned_since}
          onChange={(owned_since) => set({ owned_since })}
          error={errors.owned_since}
        />
        <Flag label={S.showPublic} checked={values.show_public} onChange={(show_public) => set({ show_public })} />
      </Section>

      <Section title={S.sections.more}>
        <CatalogPicker
          kind="labels"
          label={S.labels}
          multiple
          value={values.labels}
          onChange={(labels) => set({ labels })}
          error={errors.labels}
        />
        <Ips
          ips={values.ips}
          text={values.ip_text}
          onChange={set}
          onInvalid={(ip_text) => setErrors((e) => ({ ...e, ip_text }))}
          error={[errors.ip_text, ...ipErrors].filter(Boolean).join(' ') || undefined}
        />
        <Field invalid={errors.notes !== undefined} className="w-full min-w-0">
          <FieldLabel>{S.notes}</FieldLabel>
          <Textarea value={values.notes} onChange={(e) => set({ notes: e.target.value })} />
          <Message error={errors.notes} />
        </Field>
      </Section>

      <div className="flex flex-col gap-4 lg:col-span-2">
        {failure && (
          <Alert variant="error">
            <CircleAlertIcon aria-hidden />
            <AlertTitle>{failure}</AlertTitle>
          </Alert>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" className={BUTTON_CLASS} loading={save.isPending}>
            {S.save}
          </Button>
          <Button variant="outline" className={BUTTON_CLASS} onClick={cancel}>
            {S.cancel}
          </Button>
        </div>
      </div>
    </form>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-4">
      <h2 id={id} className="font-semibold text-lg">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Message({ error }: { error: string | undefined }) {
  return error === undefined ? null : <FieldError match>{error}</FieldError>
}

type TextFieldProps = Omit<InputProps, 'value' | 'onChange'> & {
  label: string
  value: string
  onChange: (value: string) => void
  error?: string
}

function TextField({ label, value, onChange, error, ...input }: TextFieldProps) {
  return (
    <Field invalid={error !== undefined} className="w-full min-w-0">
      <FieldLabel>{label}</FieldLabel>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        className={INPUT_CLASS}
        {...input}
      />
      <Message error={error} />
    </Field>
  )
}

type ChoiceProps<T extends string> = {
  label: string
  /** The accessible name, when the visible label alone is ambiguous (e.g. "Unit"). */
  name?: string
  value: T
  items: readonly Item<T>[]
  onChange: (value: T) => void
  error?: string
}

function Choice<T extends string>({ label, name, value, items, onChange, error }: ChoiceProps<T>) {
  return (
    <Field invalid={error !== undefined} className="w-full min-w-0">
      <FieldLabel>{label}</FieldLabel>
      <Select
        value={items.some((i) => i.value === value) ? value : null}
        onValueChange={(next: T | null) => next !== null && onChange(next)}
        items={items}
      >
        <SelectTrigger aria-label={name} className={TRIGGER_CLASS}>
          <SelectValue placeholder={strings.price.choose} />
        </SelectTrigger>
        <SelectPopup>
          {items.map((i) => (
            <SelectItem key={i.value} value={i.value} className={ITEM_CLASS}>
              {i.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <Message error={error} />
    </Field>
  )
}

type SizeFieldProps = {
  label: string
  value: SizeInput
  onChange: (value: SizeInput) => void
  error?: string
  placeholder?: string
}

function SizeField({ label, value, onChange, error, placeholder }: SizeFieldProps) {
  return (
    <div className="grid w-full grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
      <TextField
        label={label}
        value={value.value}
        onChange={(text) => onChange({ ...value, value: text })}
        error={error}
        inputMode="decimal"
        placeholder={placeholder}
      />
      <Choice
        label={S.diskUnit}
        name={S.unit(label)}
        value={value.unit}
        items={UNIT_ITEMS}
        onChange={(unit) => onChange({ ...value, unit })}
      />
    </div>
  )
}

/** Disk rows: size + unit + media each; Add focuses the new row, Remove focuses the next row's Remove, else the
 * previous row's, else Add. */
function Disks({
  disks,
  onChange,
  errors,
}: {
  disks: DiskInput[]
  onChange: (disks: DiskInput[]) => void
  errors: FormErrors
}) {
  const ref = useRef<HTMLFieldSetElement>(null)
  const all = (selector: string) => ref.current?.querySelectorAll<HTMLElement>(selector) ?? []
  const addRef = useRef<HTMLButtonElement>(null)
  const update = (n: number, patch: Partial<DiskInput>) =>
    onChange(disks.map((d, i) => (i === n ? { ...d, ...patch } : d)))

  function add() {
    flushSync(() => onChange([...disks, newDisk(disks)]))
    const inputs = all('[data-disk-size]')
    inputs[inputs.length - 1]?.focus()
  }

  function remove(n: number) {
    flushSync(() => onChange(disks.filter((_, i) => i !== n)))
    const removes = all('[data-disk-remove]')
    ;(removes[n] ?? removes[n - 1] ?? addRef.current)?.focus()
  }

  return (
    <fieldset ref={ref} className="flex w-full min-w-0 flex-col gap-3">
      <legend className={LEGEND_CLASS}>{S.disks}</legend>
      {disks.length === 0 && <p className="text-muted-foreground text-sm">{S.noDisks}</p>}
      {disks.map((d, n) => (
        // Index keys: every input is controlled, so a removed row leaves no stale state behind.
        <fieldset key={n} className="grid min-w-0 gap-3 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_6.5rem_7.5rem]">
          <legend className="px-1 font-medium text-sm">{S.disk(n + 1)}</legend>
          <TextField
            label={S.diskSize}
            value={d.size}
            onChange={(size) => update(n, { size })}
            error={errors[`disks.${n}.size`]}
            inputMode="decimal"
            data-disk-size=""
          />
          <Choice
            label={S.diskUnit}
            value={d.unit}
            items={UNIT_ITEMS}
            onChange={(unit) => update(n, { unit })}
          />
          <Choice
            label={S.media}
            value={d.media}
            items={MEDIA_ITEMS}
            onChange={(media) => update(n, { media })}
            error={errors[`disks.${n}.media`]}
          />
          <Button
            variant="ghost"
            className={`${BUTTON_CLASS} justify-self-start sm:col-span-3`}
            onClick={() => remove(n)}
            data-disk-remove=""
          >
            <XIcon aria-hidden />
            {S.removeDisk(n + 1)}
          </Button>
        </fieldset>
      ))}
      {errors.disks && <p className="text-destructive-foreground text-xs">{errors.disks}</p>}
      <Button ref={addRef} variant="outline" className={`${BUTTON_CLASS} self-start`} onClick={add}>
        <PlusIcon aria-hidden />
        {S.addDisk}
      </Button>
    </fieldset>
  )
}

function Flag({
  label,
  checked,
  onChange,
  disabled,
  hint,
}: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  hint?: string
}) {
  return (
    <Field>
      <FieldLabel className="cursor-pointer">
        <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} className={SWITCH_CLASS} />
        {label}
      </FieldLabel>
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  )
}

/** An input with Add (or Enter): each address is checked and canonicalised, then shown as a removable chip. */
function Ips({
  ips,
  text,
  onChange,
  onInvalid,
  error,
}: {
  ips: string[]
  text: string
  onChange: (patch: Partial<Pick<ServerFormValues, 'ips' | 'ip_text'>>) => void
  onInvalid: (message: string) => void
  error?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  function add() {
    const checked = checkIp(text, ips)
    if (!checked.ok) return onInvalid(checked.error)
    onChange({ ips: [...ips, checked.ip], ip_text: '' })
    inputRef.current?.focus()
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <Field invalid={error !== undefined} className="w-full min-w-0">
        <FieldLabel>{S.ipInput}</FieldLabel>
        <div className="flex w-full gap-2">
          <Input
            ref={inputRef}
            value={text}
            onChange={(e) => onChange({ ip_text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              add()
            }}
            autoComplete="off"
            spellCheck={false}
            className={INPUT_CLASS}
          />
          <Button variant="outline" className={`${BUTTON_CLASS} shrink-0`} onClick={add}>
            <PlusIcon aria-hidden />
            {S.addIp}
          </Button>
        </div>
        <Message error={error} />
      </Field>
      {ips.length > 0 && (
        <ul aria-label={S.ips} className="flex min-w-0 flex-wrap gap-2">
          {ips.map((ip) => (
            <li key={ip} className="inline-flex min-w-0 max-w-full items-center rounded-lg border ps-3">
              <span className="min-w-0 wrap-anywhere font-mono text-sm">{ip}</span>
              <Button
                variant="ghost"
                size="icon"
                className="size-11 shrink-0 sm:size-11"
                aria-label={S.removeIp(ip)}
                onClick={() => {
                  onChange({ ips: ips.filter((x) => x !== ip) })
                  inputRef.current?.focus()
                }}
              >
                <XIcon aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Edit only: the price at creation, collapsed behind a button until it needs correcting (or has an error). */
function InitialPrice({
  value,
  onChange,
  errors,
}: {
  value: InitialPriceInput
  onChange: (value: InitialPriceInput) => void
  errors: { amount?: string; currency?: string }
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLFieldSetElement>(null)
  const currencies = useQuery(currenciesQuery)

  if (!open && errors.amount === undefined && errors.currency === undefined) {
    const parsed = parseAmount(value.amount)
    const shown = parsed.ok && value.currency ? formatMoney(parsed.cents, value.currency) : S.notSet
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm">{S.initialValue(shown)}</p>
        <Button
          variant="outline"
          className={BUTTON_CLASS}
          onClick={() => {
            flushSync(() => setOpen(true))
            ref.current?.querySelector('input')?.focus()
          }}
        >
          {S.changeInitial}
        </Button>
      </div>
    )
  }

  // A stored code without a rate any more is still offered, so the select never loses the value.
  const codes = currencies.data ?? []
  const items = (value.currency && !codes.includes(value.currency) ? [value.currency, ...codes] : codes).map(
    (code) => ({ value: code, label: code }),
  )
  return (
    <fieldset ref={ref} className="flex min-w-0 flex-col gap-3">
      <legend className={LEGEND_CLASS}>{S.initial}</legend>
      <p className="text-muted-foreground text-xs">{S.initialHint}</p>
      <div className="grid w-full gap-4 sm:grid-cols-2">
        <TextField
          label={S.initialAmount}
          value={value.amount}
          onChange={(amount) => onChange({ ...value, amount })}
          error={errors.amount}
          inputMode="decimal"
        />
        <Choice
          label={S.initialCurrency}
          value={value.currency}
          items={items}
          onChange={(currency) => onChange({ ...value, currency })}
          error={errors.currency}
        />
      </div>
    </fieldset>
  )
}
