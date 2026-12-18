import { useId, useRef, useState, type FocusEvent } from 'react'
import { flushSync } from 'react-dom'
import { PlusIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { originalPriceState, type PriceInput } from '@/lib/money'
import { strings } from '@/strings'
import { PriceField, type PriceErrors } from './PriceField'

const S = strings.price
const LABELS = { amount: S.originalAmount, currency: S.originalCurrency, term: S.originalTerm }
export const EMPTY_PRICE: PriceInput = { amount: '', currency: '', term: '' }

export type OriginalPriceFieldProps = {
  value: PriceInput
  onChange: (value: PriceInput) => void
  errors?: PriceErrors
}

/**
 * The price before the discount: an "Add" button until used, then amount, currency and term, all three or none.
 * Once focus leaves the group with only some parts filled, one message says so and the empty parts are marked
 * invalid. "Remove" clears all three and collapses again.
 */
export function OriginalPriceField({ value, onChange, errors = {} }: OriginalPriceFieldProps) {
  const state = originalPriceState(value)
  const [open, setOpen] = useState(state !== 'empty')
  const [left, setLeft] = useState(false)
  const addRef = useRef<HTMLButtonElement>(null)
  const groupRef = useRef<HTMLFieldSetElement>(null)
  const hintId = useId()
  const errorId = useId()
  // A message on any part means a save was tried, which leaves the group even when the refusal puts focus back
  // into it before the blur check below runs.
  if (!left && Object.values(errors).some(Boolean)) setLeft(true)

  if (!open) {
    return (
      <Button
        ref={addRef}
        variant="outline"
        className="h-11 self-start sm:h-11"
        onClick={() => {
          flushSync(() => setOpen(true))
          groupRef.current?.querySelector('input')?.focus()
        }}
      >
        <PlusIcon aria-hidden />
        {S.addOriginal}
      </Button>
    )
  }

  // Focus may move into a select's popup, which is portalled outside the fieldset: check where it ended up.
  const onBlur = (e: FocusEvent<HTMLFieldSetElement>) => {
    const group = e.currentTarget
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (group.contains(active) || active?.closest('[data-slot=select-positioner]')) return
      setLeft(true)
    })
  }

  const partial = left && state === 'partial'
  // A given message wins; an `errors` key present but undefined must not hide a missing part.
  const missing = (empty: boolean) => (partial && empty) || undefined
  const shown: PriceErrors = {
    amount: errors.amount ?? missing(value.amount.trim() === ''),
    currency: errors.currency ?? missing(value.currency === ''),
    term: errors.term ?? missing(value.term === ''),
  }

  return (
    <fieldset
      ref={groupRef}
      onBlur={onBlur}
      aria-describedby={`${hintId} ${errorId}`}
      className="flex min-w-0 flex-col gap-3"
    >
      <legend className="mb-1 font-medium text-base/4.5 sm:text-sm/4">{S.original}</legend>
      <p id={hintId} className="text-muted-foreground text-xs">
        {S.originalHint}
      </p>
      <PriceField value={value} onChange={onChange} errors={shown} labels={LABELS} describedBy={errorId} />
      <p id={errorId} aria-live="polite" className="text-destructive-foreground text-xs">
        {partial ? S.allOrNone : ''}
      </p>
      <Button
        variant="ghost"
        className="h-11 self-start sm:h-11"
        onClick={() => {
          onChange(EMPTY_PRICE)
          setLeft(false)
          flushSync(() => setOpen(false))
          addRef.current?.focus()
        }}
      >
        <XIcon aria-hidden />
        {S.removeOriginal}
      </Button>
    </fieldset>
  )
}
