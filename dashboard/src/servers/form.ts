import type { CatalogRef } from '@/catalogs/picker'
import {
  amountCents,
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
import { centsToAmount } from '@/lib/money'
import { strings } from '@/strings'
import type { ServerRequest } from './api'
import type { Media, NetworkType, Server, Virt } from './schemas'

export { checkIp, clearErrors, type FormErrors } from '@/components/service/form'

const E = strings.servers.errors

export const SIZE_UNITS = ['MB', 'GB', 'TB'] as const
export type SizeUnit = (typeof SIZE_UNITS)[number]
/** A size as typed: number text plus its unit; `value: ''` means not set. */
export type SizeInput = { value: string; unit: SizeUnit }
export type DiskInput = { size: string; unit: SizeUnit; media: Media }
export type InitialPriceInput = { amount: string; currency: string }

/** The create / edit form's state: numbers stay text until saved; `''` / `null` mean not set or not chosen. */
export type ServerFormValues = PriceValues &
  AttachValues & {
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
    initial: InitialPriceInput
    promo: boolean
    flash: boolean
    keep: boolean
    active: boolean
    transferrable: boolean
    show_public: boolean
    owned_since: string
  }

// Mirrors the core's limits (`servers::model`); the core stays authoritative.
export const CPU_CORES_MAX = 4096
export const PORT_SPEED_MAX = 1_000_000
export const SIZE_MB_MAX = 2 ** 40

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
    ...defaultPrice('monthly'),
    initial: { amount: '', currency: '' },
    promo: false,
    flash: false,
    keep: true,
    active: true,
    transferrable: false,
    show_public: false,
    owned_since: '',
    ...defaultAttach(),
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

/** Prefills the edit form from a server response. */
export function toForm(s: Server): ServerFormValues {
  const size = (mb: number | null, unit: SizeUnit): SizeInput => (mb === null ? { value: '', unit } : fromMb(mb))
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
    ...priceToForm(s),
    initial: {
      amount: s.initial_price_cents === null ? '' : centsToAmount(s.initial_price_cents),
      currency: s.initial_currency ?? '',
    },
    promo: s.promo,
    flash: s.flash,
    keep: s.keep,
    active: s.active,
    transferrable: s.transferrable,
    show_public: s.show_public,
    owned_since: s.owned_since ?? '',
    ...attachToForm(s),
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
  v.disks.forEach((d, n) => require(`disks.${n}.size`, d.size.trim() === '', E.required.diskSize))

  const { price_cents, ...price } = priceRequest(v, errors)
  const initial =
    mode === 'update'
      ? {
          initial_price_cents: amountCents(errors, 'initial.amount', v.initial.amount, true),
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
    ...price,
    ...initial,
    ...applyFlash({ promo: v.promo, flash: v.flash }, v.flash),
    keep: v.keep,
    active: v.active,
    transferrable: v.transferrable,
    show_public: v.show_public,
    owned_since: v.owned_since || null,
    ...attachRequest(v, errors),
  }
  if (Object.keys(errors).length > 0 || price_cents === null) return { ok: false, errors }
  return { ok: true, body: { ...body, price_cents } }
}

// API field key → form path, where they differ (besides `disks.N.size_mb` → `disks.N.size`); the price keys are
// shared.
const FORM_PATHS = new Map([
  ['provider_id', 'provider'],
  ['location_id', 'location'],
  ['os_id', 'os'],
  ['initial_price_cents', 'initial.amount'],
  ['initial_currency', 'initial.currency'],
  ['ram_mb', 'ram'],
  ['bandwidth_mb', 'bandwidth'],
])

const REQUIRED = new Map([
  ['hostname', E.required.hostname],
  ['provider', E.required.provider],
  ['location', E.required.location],
  ['os', E.required.os],
])

/** A `422`'s `fields` keyed by form path and put in words, so each message lands under its input. */
export function formErrors(fields: Record<string, string>): FormErrors {
  return sharedFormErrors(fields, {
    path: (key) => FORM_PATHS.get(key) ?? key.replace(/^(disks\.\d+\.)size_mb$/, '$1size'),
    required: (path) => {
      if (/^disks\.\d+\.size$/.test(path)) return E.required.diskSize
      if (/^disks\.\d+\.media$/.test(path)) return E.required.media
      return REQUIRED.get(path)
    },
  })
}
