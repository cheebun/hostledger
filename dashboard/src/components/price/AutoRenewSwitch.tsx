import { Field, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import type { Term } from '@/lib/money'
import { strings } from '@/strings'

export type AutoRenewSwitchProps = {
  term: Term | ''
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}

/** Hidden for `one_time`: a one-off purchase never renews. */
export function AutoRenewSwitch({ term, checked, onCheckedChange }: AutoRenewSwitchProps) {
  if (term === 'one_time') return null
  return (
    <Field>
      <FieldLabel className="cursor-pointer">
        {/* A transparent 11 px border makes the 38×22 track a 60×44 target; the track is drawn in the padding box. */}
        <Switch
          checked={checked}
          onCheckedChange={onCheckedChange}
          className="h-[calc(var(--thumb-size)+24px)] w-[calc(var(--thumb-size)*2+20px)] border-11 border-transparent bg-clip-padding sm:[--thumb-size:--spacing(5)]"
        />
        {strings.price.autoRenew}
      </FieldLabel>
    </Field>
  )
}
