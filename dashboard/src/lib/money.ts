import { strings } from '@/strings'

/** Billing terms in the order forms list them (SPEC-pricing "Price fields"). */
export const TERMS = ['monthly', 'quarterly', 'semiannual', 'annual', 'biennial', 'triennial', 'one_time'] as const
export type Term = (typeof TERMS)[number]

/** The core's upper bound for any price (`pricing::MAX_PRICE_CENTS`): 10 billion units. */
export const MAX_PRICE_CENTS = 1_000_000_000_000

/** A price as typed in the form: the amount is text until the form is saved; `''` means not chosen. */
export type PriceInput = { amount: string; currency: string; term: Term | '' }

/** The API's `discount` object (SPEC-pricing "Arithmetic"), amounts in cents of the display currency. */
export type Discount = { ratio_bp: number; off_percent: number; savings_cents: number; savings: 'yearly' | 'one_time' }

export type AmountError = 'required' | 'negative' | 'decimals' | 'format' | 'tooLarge'
export type ParsedAmount = { ok: true; cents: number } | { ok: false; error: AmountError }

// Integer part: plain digits, or digits grouped by commas in threes. Then an optional dot and fraction.
const AMOUNT = /^(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d*))?$/
const fail = (error: AmountError): ParsedAmount => ({ ok: false, error })

/**
 * Reads a typed amount as cents, by string handling only (no floats). The one rule: `.` is the only decimal mark,
 * with at most two places; `,` may only group thousands (`1,234.56`). So `12,50` is refused rather than guessed
 * (it could mean 12.50 or 1250), more than two decimals are refused rather than rounded, and so is a minus sign.
 */
export function parseAmount(text: string): ParsedAmount {
  let s = text.trim()
  if (s === '') return fail('required')
  const negative = s.startsWith('-')
  if (negative) s = s.slice(1)
  const match = AMOUNT.exec(s)
  if (!match || !/\d/.test(s)) return fail('format')
  if (negative) return fail('negative')
  const [, int, frac = ''] = match
  if (frac.length > 2) return fail('decimals')
  const digits = `${int.replaceAll(',', '')}${frac.padEnd(2, '0')}`.replace(/^0+(?=\d)/, '')
  // 13 digits hold the limit and stay exact as a double.
  if (digits.length > 13 || Number(digits) > MAX_PRICE_CENTS) return fail('tooLarge')
  return { ok: true, cents: Number(digits) }
}

/** Cents as a plain decimal string (`1250` → `"12.50"`), the form `parseAmount` reads back. */
export function centsToAmount(cents: number): string {
  const digits = String(Math.abs(cents)).padStart(3, '0')
  return `${cents < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`
}

const formatters = new Map<string, Intl.NumberFormat>()

/** An amount for display, en-US, always two decimals (cents are hundredths in every currency, JPY too). */
export function formatMoney(cents: number, currency: string): string {
  let format = formatters.get(currency)
  if (!format) {
    format = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
    formatters.set(currency, format)
  }
  // A decimal string is formatted exactly (Intl.NumberFormat v3); the ES2022 lib types only list number.
  return format.format(centsToAmount(cents) as unknown as number)
}

/** The original price is all three parts or none. */
export function originalPriceState(p: PriceInput): 'empty' | 'complete' | 'partial' {
  const set = [p.amount.trim() !== '', p.currency !== '', p.term !== ''].filter(Boolean).length
  return set === 0 ? 'empty' : set === 3 ? 'complete' : 'partial'
}

/** The badge's text: percent off (or more, after a price increase) and the savings it covers. */
export function discountText(d: Discount, currency: string): { label: string; savings: string } {
  const S = strings.price
  const yearly = d.savings === 'yearly'
  return {
    label: d.off_percent >= 0 ? S.off(d.off_percent) : S.more(-d.off_percent),
    savings:
      d.savings_cents >= 0
        ? S.saves(formatMoney(d.savings_cents, currency), yearly)
        : S.costsMore(formatMoney(-d.savings_cents, currency), yearly),
  }
}
