import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '@/components/ui/select'
import { parseAmount, TERMS, type PriceInput, type Term } from '@/lib/money'
import { currenciesQuery } from '@/rates/api'
import { strings } from '@/strings'

const S = strings.price

/** Per part: a message shown under it, or `true` to mark it invalid when a message elsewhere explains why. */
export type PriceErrors = Partial<Record<keyof PriceInput, string | true>>
export type PriceLabels = Record<keyof PriceInput, string>

const PRICE_LABELS: PriceLabels = { amount: S.amount, currency: S.currency, term: S.term }
const TERM_ITEMS = TERMS.map((value) => ({ value, label: S.terms[value] }))

// 44 px targets at every width (the coss defaults are 28–36 px).
const INPUT_CLASS = '*:data-[slot=input]:h-11 *:data-[slot=input]:leading-11'
const TRIGGER_CLASS = 'min-h-11 min-w-0 sm:min-h-11'
const ITEM_CLASS = 'min-h-11 sm:min-h-11'

export type PriceFieldProps = {
  value: PriceInput
  onChange: (value: PriceInput) => void
  errors?: PriceErrors
  labels?: PriceLabels
  /** The id of the message elsewhere that explains the parts marked `true`. */
  describedBy?: string
}

/**
 * Amount, currency and term. The amount stays text (`inputmode="decimal"`); once the input is left, a non-empty
 * amount that `parseAmount` refuses says why. `errors` (e.g. a 422's `fields`) win over that check.
 */
export function PriceField({ value, onChange, errors = {}, labels = PRICE_LABELS, describedBy }: PriceFieldProps) {
  const [left, setLeft] = useState(false)
  const currencies = useQuery(currenciesQuery)
  const set = (patch: Partial<PriceInput>) => onChange({ ...value, ...patch })

  const parsed = parseAmount(value.amount)
  const amountError =
    errors.amount ?? (left && !parsed.ok && parsed.error !== 'required' ? S.amountErrors[parsed.error] : undefined)
  // A stored code without a rate any more is still offered, so the select never loses the value.
  const codes = currencies.data ?? []
  const currencyItems = value.currency && !codes.includes(value.currency) ? [value.currency, ...codes] : codes
  // A part is never invalid without a message that says why.
  const describe = (part: keyof PriceInput) => (errors[part] === true ? describedBy : undefined)

  return (
    <div className="grid w-full gap-4 sm:grid-cols-3">
      <Field invalid={amountError !== undefined} className="min-w-0">
        <FieldLabel>{labels.amount}</FieldLabel>
        <Input
          value={value.amount}
          onChange={(e) => set({ amount: e.target.value })}
          onBlur={() => setLeft(true)}
          aria-describedby={describe('amount')}
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          className={INPUT_CLASS}
        />
        <Message error={amountError} />
      </Field>
      <Field invalid={errors.currency !== undefined || currencies.isError} className="min-w-0">
        <FieldLabel>{labels.currency}</FieldLabel>
        <Select
          value={value.currency || null}
          onValueChange={(currency) => set({ currency: currency ?? '' })}
          items={currencyItems.map((code) => ({ value: code, label: code }))}
        >
          <SelectTrigger className={TRIGGER_CLASS} aria-describedby={describe('currency')}>
            <SelectValue placeholder={S.choose} />
          </SelectTrigger>
          <SelectPopup>
            {currencyItems.map((code) => (
              <SelectItem key={code} value={code} className={ITEM_CLASS}>
                {code}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Message error={errors.currency ?? (currencies.isError ? S.currenciesFailed : undefined)} />
      </Field>
      <Field invalid={errors.term !== undefined} className="min-w-0">
        <FieldLabel>{labels.term}</FieldLabel>
        <Select
          value={value.term || null}
          onValueChange={(term: Term | null) => set({ term: term ?? '' })}
          items={TERM_ITEMS}
        >
          <SelectTrigger className={TRIGGER_CLASS} aria-describedby={describe('term')}>
            <SelectValue placeholder={S.choose} />
          </SelectTrigger>
          <SelectPopup>
            {TERM_ITEMS.map((t) => (
              <SelectItem key={t.value} value={t.value} className={ITEM_CLASS}>
                {t.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Message error={errors.term} />
      </Field>
    </div>
  )
}

function Message({ error }: { error: string | true | undefined }) {
  return typeof error === 'string' ? <FieldError match>{error}</FieldError> : null
}
