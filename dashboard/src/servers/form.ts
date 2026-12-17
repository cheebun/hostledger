import type { CatalogRef } from '@/catalogs/picker'
import { centsToAmount, parseAmount, type PriceInput } from '@/lib/money'
import { strings } from '@/strings'
import type { ServerRequest } from './api'
import type { Media, NetworkType, Server, Virt } from './schemas'

const E = strings.servers.errors

export const SIZE_UNITS = ['MB', 'GB', 'TB'] as const
export type SizeUnit = (typeof SIZE_UNITS)[number]
/** A size as typed: number text plus its unit; `value: ''` means not set. */
export type SizeInput = { value: string; unit: SizeUnit }
export type DiskInput = { size: string; unit: SizeUnit; media: Media }
export type InitialPriceInput = { amount: string; currency: string }

/** The create / edit form's state: numbers stay text until saved; `''` / `null` mean not set or not chosen. */
export type ServerFormValues = {
  hostname: string
  plan: string
  provider: CatalogRef | null
  location: CatalogRef | null
  os: CatalogRef | null
  virt: Virt
  cpu_cores: string
  cpu_model: string
  ram: SizeInput
  disks: DiskInput[]
  bandwidth: SizeInput
  port_speed_mbps: string
  network_type: NetworkType | ''
  price: PriceInput
  next_due_date: string
  auto_renew: boolean
  original: PriceInput
  initial: InitialPriceInput
  promo: boolean
  flash: boolean
  keep: boolean
  active: boolean
  transferrable: boolean
  show_public: boolean
  owned_since: string
  labels: CatalogRef[]
  ips: string[]
  /** The IP input's text, not added yet; Save adds it when it is valid. */
  ip_text: string
  notes: string
}

/** Form field path (`price.amount`, `disks.1.size`, `ips.3`, …) → message. */
export type FormErrors = Record<string, string>

// Mirrors the core's limits (`servers::model`); the core stays authoritative.
export const CPU_CORES_MAX = 4096
export const PORT_SPEED_MAX = 1_000_000
export const SIZE_MB_MAX = 2 ** 40

const NO_PRICE: PriceInput = { amount: '', currency: '', term: '' }

export function defaultValues(): ServerFormValues {
  return {
    hostname: '',
    plan: '',
    provider: null,
    location: null,
    os: null,
    virt: 'kvm',
    cpu_cores: '',
    cpu_model: '',
    ram: { value: '', unit: 'GB' },
    disks: [],
    bandwidth: { value: '', unit: 'TB' },
    port_speed_mbps: '',
    network_type: '',
    price: { amount: '', currency: 'USD', term: 'monthly' },
    next_due_date: '',
    auto_renew: false,
    original: { ...NO_PRICE },
    initial: { amount: '', currency: '' },
    promo: false,
    flash: false,
    keep: true,
    active: true,
    transferrable: false,
    show_public: false,
    owned_since: '',
    labels: [],
    ips: [],
    ip_text: '',
    notes: '',
  }
}

/** Flash implies Promo (SPEC-servers decision 11): checking Flash checks Promo; unchecking it leaves Promo as is.
 * The form disables Promo while `flash` is true. */
export function applyFlash<T extends { promo: boolean; flash: boolean }>(flags: T, flash: boolean): T {
  return { ...flags, flash, promo: flash || flags.promo }
}

/** A new disk row: empty size, the last row's unit and media (GB on SSD for the first). */
export function newDisk(disks: readonly DiskInput[]): DiskInput {
  const last = disks.at(-1)
  return { size: '', unit: last?.unit ?? 'GB', media: last?.media ?? 'ssd' }
}

type Parsed<K extends string, T> = ({ ok: true } & Record<K, T>) | { ok: false; error: string }

const UNIT_MB: Record<SizeUnit, bigint> = { MB: 1n, GB: 1024n, TB: 1024n * 1024n }
const DECIMAL = /^(\d+)(?:\.(\d+))?$/

/** A typed size in whole MB, 1024-based; empty → `null`. Exact (BigInt): `1.5 GB` is 1536, `0.5 MB` is refused. */
export function parseSize(text: string, unit: SizeUnit): Parsed<'mb', number | null> {
  const s = text.trim()
  if (s === '') return { ok: true, mb: null }
  const match = DECIMAL.exec(s)
  if (!match) return { ok: false, error: E.size }
  const [, int, frac = ''] = match
  const scaled = BigInt(int + frac) * UNIT_MB[unit]
  const scale = 10n ** BigInt(frac.length)
  if (scaled > BigInt(SIZE_MB_MAX) * scale) return { ok: false, error: E.sizeRange }
  if (scaled % scale !== 0n) return { ok: false, error: E.size }
  const mb = Number(scaled / scale)
  return mb < 1 ? { ok: false, error: E.sizeRange } : { ok: true, mb }
}

/** MB in the largest unit that shows it exactly with ≤ 2 decimals (`1536` → 1.5 GB); `parseSize` reads it back. */
export function fromMb(mb: number): SizeInput {
  for (const unit of ['TB', 'GB'] as const) {
    const factor = Number(UNIT_MB[unit])
    // ≤ 2⁴⁰ × 100, well inside the exact integer range of a double.
    if (mb >= factor && (mb * 100) % factor === 0) {
      const hundredths = (mb * 100) / factor
      const frac = hundredths % 100
      const decimals = frac ? `.${String(frac).padStart(2, '0').replace(/0$/, '')}` : ''
      return { value: `${Math.floor(hundredths / 100)}${decimals}`, unit }
    }
  }
  return { value: String(mb), unit: 'MB' }
}

/** A whole number from 1 to `max`; empty → `null`. */
export function parseCount(text: string, max: number): Parsed<'value', number | null> {
  const s = text.trim()
  if (s === '') return { ok: true, value: null }
  const n = Number(s)
  return /^\d+$/.test(s) && n >= 1 && n <= max ? { ok: true, value: n } : { ok: false, error: E.count(max) }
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

/** Prefills the edit form from a server response. */
export function toForm(s: Server): ServerFormValues {
  const size = (mb: number | null, unit: SizeUnit): SizeInput => (mb === null ? { value: '', unit } : fromMb(mb))
  const amount = (cents: number | null) => (cents === null ? '' : centsToAmount(cents))
  return {
    hostname: s.hostname,
    plan: s.plan ?? '',
    provider: s.provider,
    location: s.location,
    os: s.os,
    virt: s.virt,
    cpu_cores: s.cpu_cores?.toString() ?? '',
    cpu_model: s.cpu_model ?? '',
    ram: size(s.ram_mb, 'GB'),
    disks: s.disks.map((d) => {
      const { value, unit } = fromMb(d.size_mb)
      return { size: value, unit, media: d.media }
    }),
    bandwidth: size(s.bandwidth_mb, 'TB'),
    port_speed_mbps: s.port_speed_mbps?.toString() ?? '',
    network_type: s.network_type ?? '',
    price: { amount: centsToAmount(s.price_cents), currency: s.currency, term: s.term },
    next_due_date: s.next_due_date ?? '',
    auto_renew: s.auto_renew,
    original: {
      amount: amount(s.original_price_cents),
      currency: s.original_currency ?? '',
      term: s.original_term ?? '',
    },
    initial: { amount: amount(s.initial_price_cents), currency: s.initial_currency ?? '' },
    promo: s.promo,
    flash: s.flash,
    keep: s.keep,
    active: s.active,
    transferrable: s.transferrable,
    show_public: s.show_public,
    owned_since: s.owned_since ?? '',
    labels: s.labels,
    ips: s.ips,
    ip_text: '',
    notes: s.notes,
  }
}

/**
 * The `POST` (`create`) or `PUT` (`update`) body, or every error found in one pass: required fields left empty and
 * inputs that cannot be encoded (amounts, sizes, counts). Everything else goes as typed for the core to validate.
 * Create never sends the initial price (the core copies the price); `one_time` never auto-renews.
 */
export function toRequest(
  v: ServerFormValues,
  mode: 'create' | 'update',
): { ok: true; body: ServerRequest } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {}
  const take = <T>(key: string, r: Parsed<'value', T>): T | null => {
    if (r.ok) return r.value
    errors[key] = r.error
    return null
  }
  const cents = (key: string, text: string, optional: boolean) => {
    if (optional && text.trim() === '') return null
    const r = parseAmount(text)
    return take(key, r.ok ? { ok: true, value: r.cents } : { ok: false, error: strings.price.amountErrors[r.error] })
  }
  const mb = (key: string, text: string, unit: SizeUnit) => {
    const r = parseSize(text, unit)
    return take(key, r.ok ? { ok: true, value: r.mb } : r)
  }
  const require = (key: string, missing: boolean, message: string) => {
    if (missing) errors[key] = message
  }

  require('hostname', v.hostname.trim() === '', E.required.hostname)
  require('provider', v.provider === null, E.required.provider)
  require('location', v.location === null, E.required.location)
  require('os', v.os === null, E.required.os)
  require('price.currency', v.price.currency === '', E.required.currency)
  require('price.term', v.price.term === '', E.required.term)
  v.disks.forEach((d, n) => require(`disks.${n}.size`, d.size.trim() === '', E.required.diskSize))

  const typed = v.ip_text.trim() === '' ? null : checkIp(v.ip_text, v.ips)
  if (typed && !typed.ok) errors.ip_text = typed.error
  const priceCents = cents('price.amount', v.price.amount, false)
  const originalCents = cents('original.amount', v.original.amount, true)
  const initial =
    mode === 'update'
      ? {
          initial_price_cents: cents('initial.amount', v.initial.amount, true),
          initial_currency: v.initial.currency || null,
        }
      : {}
  const body = {
    hostname: v.hostname,
    plan: v.plan,
    provider_id: v.provider?.id ?? null,
    location_id: v.location?.id ?? null,
    os_id: v.os?.id ?? null,
    virt: v.virt,
    cpu_cores: take('cpu_cores', parseCount(v.cpu_cores, CPU_CORES_MAX)),
    cpu_model: v.cpu_model,
    ram_mb: mb('ram', v.ram.value, v.ram.unit),
    disks: v.disks.map((d, n) => ({ size_mb: mb(`disks.${n}.size`, d.size, d.unit), media: d.media })),
    bandwidth_mb: mb('bandwidth', v.bandwidth.value, v.bandwidth.unit),
    port_speed_mbps: take('port_speed_mbps', parseCount(v.port_speed_mbps, PORT_SPEED_MAX)),
    network_type: v.network_type || null,
    currency: v.price.currency || null,
    term: v.price.term || null,
    next_due_date: v.next_due_date || null,
    auto_renew: v.price.term !== 'one_time' && v.auto_renew,
    original_price_cents: originalCents,
    original_currency: v.original.currency || null,
    original_term: v.original.term || null,
    ...initial,
    ...applyFlash({ promo: v.promo, flash: v.flash }, v.flash),
    keep: v.keep,
    active: v.active,
    transferrable: v.transferrable,
    show_public: v.show_public,
    owned_since: v.owned_since || null,
    labels: v.labels.map((l) => l.id),
    ips: typed?.ok ? [...v.ips, typed.ip] : v.ips,
    notes: v.notes,
  }
  if (Object.keys(errors).length > 0 || priceCents === null) return { ok: false, errors }
  return { ok: true, body: { ...body, price_cents: priceCents } }
}

/** `errors` without those of the changed fields (`price` drops `price.amount` too); the same object when none. */
export function clearErrors(errors: FormErrors, fields: readonly string[]): FormErrors {
  const stale = (key: string) => fields.some((f) => key === f || key.startsWith(`${f}.`))
  return Object.keys(errors).some(stale) ? Object.fromEntries(Object.entries(errors).filter(([k]) => !stale(k))) : errors
}

// API field key → form path, where they differ (besides `disks.N.size_mb` → `disks.N.size`).
const FORM_PATHS = new Map([
  ['provider_id', 'provider'],
  ['location_id', 'location'],
  ['os_id', 'os'],
  ['price_cents', 'price.amount'],
  ['currency', 'price.currency'],
  ['term', 'price.term'],
  ['original_price_cents', 'original.amount'],
  ['original_currency', 'original.currency'],
  ['original_term', 'original.term'],
  ['initial_price_cents', 'initial.amount'],
  ['initial_currency', 'initial.currency'],
  ['ram_mb', 'ram'],
  ['bandwidth_mb', 'bandwidth'],
])

const REQUIRED: Record<string, string> = {
  hostname: E.required.hostname,
  provider: E.required.provider,
  location: E.required.location,
  os: E.required.os,
  'price.amount': strings.price.amountErrors.required,
  'price.currency': E.required.currency,
  'price.term': E.required.term,
}

/** A core message in words; one the form does not know is shown as sent. */
function inWords(path: string, message: string): string {
  if (message === 'required') {
    if (/^disks\.\d+\.size$/.test(path)) return E.required.diskSize
    if (/^disks\.\d+\.media$/.test(path)) return E.required.media
    return REQUIRED[path] ?? E.required.other
  }
  const between = /^must be between 1 and (\d+)$/.exec(message)
  return between ? E.count(Number(between[1])) : (E.core[message] ?? message)
}

/** A `422`'s `fields` keyed by form path and put in words, so each message lands under its input. */
export function formErrors(fields: Record<string, string>): FormErrors {
  return Object.fromEntries(
    Object.entries(fields).map(([key, message]) => {
      const path = FORM_PATHS.get(key) ?? key.replace(/^(disks\.\d+\.)size_mb$/, '$1size')
      return [path, inWords(path, message)]
    }),
  )
}
