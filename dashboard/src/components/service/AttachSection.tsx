import { useRef } from 'react'
import { PlusIcon, XIcon } from 'lucide-react'
import { CatalogPicker } from '@/components/catalog/CatalogPicker'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { strings } from '@/strings'
import { BUTTON_CLASS, INPUT_CLASS, Message, Section } from './fields'
import { checkIp, type AttachValues, type FormErrors } from './form'

const S = strings.service

/** The Labels / IPs / Notes section. `onIpInvalid` shows why an address typed into the IP input was not added. */
export function AttachSection({
  values,
  errors,
  set,
  onIpInvalid,
}: {
  values: AttachValues
  errors: FormErrors
  set: (patch: Partial<AttachValues>) => void
  onIpInvalid: (message: string) => void
}) {
  const ipErrors = Object.entries(errors)
    .filter(([key]) => /^ips(\.\d+)?$/.test(key))
    .map(([key, message]) => (key === 'ips' ? message : `${values.ips[Number(key.slice(4))] ?? key}: ${message}`))

  return (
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
        onInvalid={onIpInvalid}
        error={[errors.ip_text, ...ipErrors].filter(Boolean).join(' ') || undefined}
      />
      <Field invalid={errors.notes !== undefined} className="w-full min-w-0">
        <FieldLabel>{S.notes}</FieldLabel>
        <Textarea value={values.notes} onChange={(e) => set({ notes: e.target.value })} />
        <Message error={errors.notes} />
      </Field>
    </Section>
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
  onChange: (patch: Partial<Pick<AttachValues, 'ips' | 'ip_text'>>) => void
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
