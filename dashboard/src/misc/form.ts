import type { CatalogRef } from '@/catalogs/picker'
import {
  attachRequest,
  attachToForm,
  defaultAttach,
  defaultPrice,
  formErrors as sharedFormErrors,
  priceRequest,
  priceToForm,
  type AttachValues,
  type FormErrors,
  type PriceValues,
} from '@/components/service/form'
import { strings } from '@/strings'
import type { MiscRequest } from './api'
import type { Misc } from './schemas'

export { clearErrors, type FormErrors } from '@/components/service/form'

const E = strings.misc.errors

/** The create / edit form's state; `''` means not set; a `null` provider is "No provider". */
export type MiscFormValues = PriceValues &
  AttachValues & {
    name: string
    provider: CatalogRef | null
    active: boolean
    owned_since: string
  }

export function defaultValues(): MiscFormValues {
  return {
    name: '',
    provider: null,
    ...defaultPrice('monthly'),
    active: true,
    owned_since: '',
    ...defaultAttach(),
  }
}

/** Prefills the edit form from a misc service response. */
export function toForm(m: Misc): MiscFormValues {
  return {
    name: m.name,
    provider: m.provider,
    ...priceToForm(m),
    active: m.active,
    owned_since: m.owned_since ?? '',
    ...attachToForm(m),
  }
}

/**
 * The `POST` / `PUT` body, or every error found in one pass: a blank name, a missing price part, inputs that cannot be
 * encoded. The core checks the name's length and characters. Misc services have no promo, flash, keep or initial price.
 */
export function toRequest(v: MiscFormValues): { ok: true; body: MiscRequest } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {}
  if (v.name.trim() === '') errors.name = E.required.name
  const body = {
    name: v.name,
    provider_id: v.provider?.id ?? null,
    ...priceRequest(v, errors),
    active: v.active,
    owned_since: v.owned_since || null,
    ...attachRequest(v, errors),
  }
  const { price_cents } = body
  if (Object.keys(errors).length > 0 || price_cents === null) return { ok: false, errors }
  return { ok: true, body: { ...body, price_cents } }
}

function formPath(key: string): string {
  return key === 'provider_id' ? 'provider' : key
}

/** A `422`'s `fields` keyed by form path and put in words, so each message lands under its input; the service's own
 * messages (an unknown provider) in misc words. */
export function formErrors(fields: Record<string, string>): FormErrors {
  const errors = sharedFormErrors(fields, {
    path: formPath,
    required: (path) => (path === 'name' ? E.required.name : undefined),
  })
  for (const [key, message] of Object.entries(fields)) {
    const words = E.core[message]
    if (words) errors[formPath(key)] = words
  }
  return errors
}
