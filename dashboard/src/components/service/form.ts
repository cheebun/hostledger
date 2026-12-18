import type { CatalogRef } from '@/catalogs/picker'
import { centsToAmount, parseAmount, type PriceInput, type Term } from '@/lib/money'
import { strings } from '@/strings'

const E = strings.servers.errors

/** Form field path (`price.amount`, `disks.1.size`, `ips.3`, …) → message. */
export type FormErrors = Record<string, string>

export type Parsed<K extends string, T> = ({ ok: true } & Record<K, T>) | { ok: false; error: string }

/** The Price section's state, the same for every service type. */
export type PriceValues = {
  price: PriceInput
  next_due_date: string
  auto_renew: boolean
  original: PriceInput
}

/** The Labels / IPs / Notes section's state. */
export type AttachValues = {
  labels: CatalogRef[]
  ips: string[]
  /** The IP input's text, not added yet; Save adds it when it is valid. */
  ip_text: string
  notes: string
}

/** The price fields of an item response. */
type PriceItem = {
  price_cents: number
  currency: string
  term: Term
  next_due_date: string | null
  auto_renew: boolean
  original_price_cents: number | null
  original_currency: string | null
  original_term: Term | null
}

export function defaultPrice(term: Term): PriceValues {
  return {
    price: { amount: '', currency: 'USD', term },
    next_due_date: '',
    auto_renew: false,
    original: { amount: '', currency: '', term: '' },
  }
}

export function defaultAttach(): AttachValues {
  return { labels: [], ips: [], ip_text: '', notes: '' }
}

export function priceToForm(item: PriceItem): PriceValues {
  return {
    price: { amount: centsToAmount(item.price_cents), currency: item.currency, term: item.term },
    next_due_date: item.next_due_date ?? '',
    auto_renew: item.auto_renew,
    original: {
      amount: item.original_price_cents === null ? '' : centsToAmount(item.original_price_cents),
      currency: item.original_currency ?? '',
      term: item.original_term ?? '',
    },
  }
}

export function attachToForm(item: { labels: CatalogRef[]; ips: string[]; notes: string }): AttachValues {
  return { labels: item.labels, ips: item.ips, ip_text: '', notes: item.notes }
}

/** Cents from an amount input; on failure `null` with the error recorded under `key`. An empty optional amount is
 * `null` without an error. */
export function amountCents(errors: FormErrors, key: string, text: string, optional: boolean): number | null {
  if (optional && text.trim() === '') return null
  const r = parseAmount(text)
  if (r.ok) return r.cents
  errors[key] = strings.price.amountErrors[r.error]
  return null
}

/** The request's price fields, recording missing or unreadable parts in `errors`; `one_time` never auto-renews. */
export function priceRequest(v: PriceValues, errors: FormErrors) {
  if (v.price.currency === '') errors['price.currency'] = E.required.currency
  if (v.price.term === '') errors['price.term'] = E.required.term
  return {
    price_cents: amountCents(errors, 'price.amount', v.price.amount, false),
    currency: v.price.currency || null,
    term: v.price.term || null,
    next_due_date: v.next_due_date || null,
    auto_renew: v.price.term !== 'one_time' && v.auto_renew,
    original_price_cents: amountCents(errors, 'original.amount', v.original.amount, true),
    original_currency: v.original.currency || null,
    original_term: v.original.term || null,
  }
}

/** The request's labels (as ids), IPs and notes; an IP typed but not added yet goes along when it is valid, else its
 * error is recorded under `ip_text`. */
export function attachRequest(v: AttachValues, errors: FormErrors) {
  const typed = v.ip_text.trim() === '' ? null : checkIp(v.ip_text, v.ips)
  if (typed && !typed.ok) errors.ip_text = typed.error
  return {
    labels: v.labels.map((l) => l.id),
    ips: typed?.ok ? [...v.ips, typed.ip] : v.ips,
    notes: v.notes,
  }
}

const OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
// Four decimal octets without leading zeros, as Rust's `Ipv4Addr` parser takes them.
const IPV4 = new RegExp(`^${OCTET}(\\.${OCTET}){3}$`)
const HEX_GROUP = /^[0-9a-fA-F]{1,4}$/

/** The eight 16-bit groups of an IPv6 address (`::` for one or more zero groups, IPv4 allowed last), or `null`. */
function ipv6Groups(s: string): number[] | null {
  const parts = (text: string, ipv4Last: boolean): number[] | null => {
    if (text === '') return []
    const pieces = text.split(':')
    const groups: number[] = []
    for (const [i, p] of pieces.entries()) {
      if (ipv4Last && i === pieces.length - 1 && IPV4.test(p)) {
        const [a, b, c, d] = p.split('.').map(Number)
        groups.push((a << 8) | b, (c << 8) | d)
      } else if (HEX_GROUP.test(p)) {
        groups.push(Number.parseInt(p, 16))
      } else return null
    }
    return groups
  }
  const halves = s.split('::')
  if (halves.length === 1) {
    const all = parts(s, true)
    return all?.length === 8 ? all : null
  }
  if (halves.length !== 2) return null
  const head = parts(halves[0], false)
  const tail = parts(halves[1], true)
  if (!head || !tail || head.length + tail.length > 7) return null
  return [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail]
}

/** RFC 5952 text, as Rust's `Ipv6Addr` prints it: IPv4-mapped as `::ffff:a.b.c.d`, else the longest run of ≥ 2 zero
 * groups (the first on a tie) as `::`. */
function ipv6Text(g: number[]): string {
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return `::ffff:${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`
  }
  let [start, len] = [-1, 0]
  for (let i = 0; i < 8; ) {
    let j = i
    while (j < 8 && g[j] === 0) j++
    if (j - i > len) [start, len] = [i, j - i]
    i = j === i ? i + 1 : j
  }
  const hex = (xs: number[]) => xs.map((x) => x.toString(16)).join(':')
  return len < 2 ? hex(g) : `${hex(g.slice(0, start))}::${hex(g.slice(start + len))}`
}

/** An address typed into the IP input, trimmed and in canonical form; refused when malformed or already in `ips`. */
export function checkIp(text: string, ips: readonly string[]): Parsed<'ip', string> {
  const s = text.trim()
  const groups = ipv6Groups(s)
  const ip = IPV4.test(s) ? s : groups && ipv6Text(groups)
  if (!ip) return { ok: false, error: E.ip }
  return ips.includes(ip) ? { ok: false, error: E.ipDuplicate } : { ok: true, ip }
}

/** `errors` without those of the changed fields (`price` drops `price.amount` too); the same object when none. */
export function clearErrors(errors: FormErrors, fields: readonly string[]): FormErrors {
  const stale = (key: string) => fields.some((f) => key === f || key.startsWith(`${f}.`))
  return Object.keys(errors).some(stale) ? Object.fromEntries(Object.entries(errors).filter(([k]) => !stale(k))) : errors
}

// API field key → form path for the shared fields, where they differ.
const PATHS = new Map([
  ['price_cents', 'price.amount'],
  ['currency', 'price.currency'],
  ['term', 'price.term'],
  ['original_price_cents', 'original.amount'],
  ['original_currency', 'original.currency'],
  ['original_term', 'original.term'],
])

const REQUIRED = new Map([
  ['price.amount', strings.price.amountErrors.required],
  ['price.currency', E.required.currency],
  ['price.term', E.required.term],
])

/** A type's own part of the `422` mapping: its API keys → form paths (identity when unchanged) and its "required"
 * messages by form path (`undefined` → the generic one). */
export type OwnErrorPaths = {
  path: (key: string) => string
  required: (path: string) => string | undefined
}

/** A core message in words; one the form does not know is shown as sent. */
function inWords(path: string, message: string, own: OwnErrorPaths): string {
  if (message === 'required') return REQUIRED.get(path) ?? own.required(path) ?? E.required.other
  const between = /^must be between 1 and (\d+)$/.exec(message)
  return between ? E.count(Number(between[1])) : (E.core[message] ?? message)
}

/** A `422`'s `fields` keyed by form path and put in words, so each message lands under its input. */
export function formErrors(fields: Record<string, string>, own: OwnErrorPaths): FormErrors {
  return Object.fromEntries(
    Object.entries(fields).map(([key, message]) => {
      const path = PATHS.get(key) ?? own.path(key)
      return [path, inWords(path, message, own)]
    }),
  )
}

/** Form paths the shared sections show. */
const PLACED = /^((price|original)\.(amount|currency|term)|next_due_date|labels|ips(\.\d+)?|ip_text|notes)$/

/** The errors no input shows (outside the shared sections and the type's `own` paths) as `key message, …` for the
 * alert; `''` when every error has its place. */
export function unplacedErrors(errors: FormErrors, own: RegExp): string {
  return Object.entries(errors)
    .filter(([key]) => !PLACED.test(key) && !own.test(key))
    .map(([key, message]) => `${key} ${message}`)
    .join(', ')
}

/** Moves focus to the first invalid control in `form`, in document order. */
export function focusFirstInvalid(form: HTMLElement | null): void {
  form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
}
