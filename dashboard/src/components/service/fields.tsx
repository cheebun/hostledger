import { useId, type ReactNode } from 'react'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input, type InputProps } from '@/components/ui/input'

// 44 px targets at every width (the coss defaults are 28–36 px).
export const INPUT_CLASS = '*:data-[slot=input]:h-11 *:data-[slot=input]:leading-11'
export const BUTTON_CLASS = 'h-11 sm:h-11'

/** A form section with its heading as the accessible name. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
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

export function Message({ error }: { error: string | undefined }) {
  return error === undefined ? null : <FieldError match>{error}</FieldError>
}

type TextFieldProps = Omit<InputProps, 'value' | 'onChange'> & {
  label: string
  value: string
  onChange: (value: string) => void
  error?: string
}

export function TextField({ label, value, onChange, error, ...input }: TextFieldProps) {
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
