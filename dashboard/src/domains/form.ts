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
  type Parsed,
  type PriceValues,
} from '@/components/service/form'
import { strings } from '@/strings'
import type { DomainRequest } from './api'
import type { Domain } from './schemas'

export { checkIp, clearErrors, type FormErrors } from '@/components/service/form'

const E = strings.domains.errors

/** The create / edit form's state; `''` / `null` mean not set or not chosen. */
export type DomainFormValues = PriceValues &
  AttachValues & {
    name: string
    registrar: CatalogRef | null
    ns1: string
    ns2: string
    ns3: string
    active: boolean
    owned_since: string
  }

export const NAMESERVERS = ['ns1', 'ns2', 'ns3'] as const

// Mirrors the core's rules (`domains::model::normalize_name`); the core stays authoritative.
const NAME_MAX_CHARS = 253
const LABEL_MAX_CHARS = 63
// Rust's `char::is_alphanumeric` (Alphabetic or Numeric) and `char::is_numeric` (Nd, Nl, No).
const LABEL_CHARS = /^[\p{Alphabetic}\p{N}-]+$/u
const ALL_DIGITS = /^\p{N}+$/u
// Rust's `str::trim` drops White_Space, which differs from JS `trim` (U+FEFF, U+0085).
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu

/** Characters as the core counts them: code points, not UTF-16 units. */
function chars(s: string): number {
  return [...s].length
}

function labelOk(label: string): boolean {
  const n = chars(label)
  return n >= 1 && n <= LABEL_MAX_CHARS && !label.startsWith('-') && !label.endsWith('-') && LABEL_CHARS.test(label)
}

/** A domain or nameserver name as the core stores it (trimmed, one trailing dot dropped, lower-case), or the error:
 * at least two labels of letters (any script), digits or `-`, 1–63 characters each, not starting or ending with
 * `-`; at most 253 characters; the last label not all digits (no IPv4 literals). */
export function checkDomainName(text: string): Parsed<'name', string> {
  const trimmed = text.replace(EDGE_SPACE, '')
  const name = (trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed).toLowerCase()
  const labels = name.split('.')
  const ok =
    chars(name) <= NAME_MAX_CHARS &&
    labels.length >= 2 &&
    labels.every(labelOk) &&
    !ALL_DIGITS.test(labels[labels.length - 1])
  return ok ? { ok: true, name } : { ok: false, error: E.name }
}

export function defaultValues(): DomainFormValues {
  return {
    name: '',
    registrar: null,
    ns1: '',
    ns2: '',
    ns3: '',
    ...defaultPrice('annual'),
    active: true,
    owned_since: '',
    ...defaultAttach(),
  }
}

/** Prefills the edit form from a domain response. */
export function toForm(d: Domain): DomainFormValues {
  return {
    name: d.name,
    registrar: d.registrar,
    ns1: d.ns1 ?? '',
    ns2: d.ns2 ?? '',
    ns3: d.ns3 ?? '',
    ...priceToForm(d),
    active: d.active,
    owned_since: d.owned_since ?? '',
    ...attachToForm(d),
  }
}

/**
 * The `POST` / `PUT` body, or every error found in one pass: required fields left empty, names the core would refuse,
 * and inputs that cannot be encoded. Names go normalised; an empty nameserver is `null`. Domains have no promo, flash,
 * keep or initial price.
 */
export function toRequest(v: DomainFormValues): { ok: true; body: DomainRequest } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {}
  function name(key: string, text: string): string | null {
    if (text.trim() === '') return null
    const r = checkDomainName(text)
    if (r.ok) return r.name
    errors[key] = r.error
    return null
  }

  if (v.name.trim() === '') errors.name = E.required.name
  if (v.registrar === null) errors.registrar = E.required.registrar
  const body = {
    name: name('name', v.name) ?? v.name,
    registrar_id: v.registrar?.id ?? null,
    ns1: name('ns1', v.ns1),
    ns2: name('ns2', v.ns2),
    ns3: name('ns3', v.ns3),
    ...priceRequest(v, errors),
    active: v.active,
    owned_since: v.owned_since || null,
    ...attachRequest(v, errors),
  }
  const { price_cents } = body
  if (Object.keys(errors).length > 0 || price_cents === null) return { ok: false, errors }
  return { ok: true, body: { ...body, price_cents } }
}

const REQUIRED = new Map([
  ['name', E.required.name],
  ['registrar', E.required.registrar],
])

function formPath(key: string): string {
  return key === 'registrar_id' ? 'registrar' : key
}

/** A `422`'s `fields` keyed by form path and put in words, so each message lands under its input; the domain's own
 * messages (`not a valid domain name`, `already exists`, an unknown registrar) in domain words. */
export function formErrors(fields: Record<string, string>): FormErrors {
  const errors = sharedFormErrors(fields, { path: formPath, required: (path) => REQUIRED.get(path) })
  for (const [key, message] of Object.entries(fields)) {
    const words = E.core[message]
    if (words) errors[formPath(key)] = words
  }
  return errors
}
