import type { ReactNode } from 'react'
import { AutoRenewSwitch } from '@/components/price/AutoRenewSwitch'
import { OriginalPriceField } from '@/components/price/OriginalPriceField'
import { PriceField, type PriceErrors } from '@/components/price/PriceField'
import { strings } from '@/strings'
import { Section, TextField } from './fields'
import type { FormErrors, PriceValues } from './form'

/** The Price section: price, auto-renew, due date (labelled per type), original price, then any type's extras. */
export function PriceSection({
  values,
  errors,
  set,
  dueLabel,
  children,
}: {
  values: PriceValues
  errors: FormErrors
  set: (patch: Partial<PriceValues>) => void
  dueLabel: string
  children?: ReactNode
}) {
  function priceErrors(prefix: string): PriceErrors {
    return {
      amount: errors[`${prefix}.amount`],
      currency: errors[`${prefix}.currency`],
      term: errors[`${prefix}.term`],
    }
  }

  return (
    <Section title={strings.servers.sections.price}>
      <PriceField value={values.price} onChange={(price) => set({ price })} errors={priceErrors('price')} />
      <AutoRenewSwitch
        term={values.price.term}
        checked={values.auto_renew}
        onCheckedChange={(auto_renew) => set({ auto_renew })}
      />
      <TextField
        label={dueLabel}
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
      {children}
    </Section>
  )
}
