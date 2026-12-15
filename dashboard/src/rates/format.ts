/** The currencies forms list first (SPEC-pricing), shown in the Settings rates table. */
export const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'CNY'] as const

/** A decimal rate string cut (not rounded) to 4 places by string handling: `"0.9213456789"` → `"0.9213"`. */
export function trimRate(rate: string): string {
  const [int, frac = ''] = rate.split('.')
  return `${int}.${frac.padEnd(4, '0').slice(0, 4)}`
}

/** Unix seconds as `YYYY-MM-DD HH:MM UTC`, the same in every browser and time zone. */
export function formatUtc(seconds: number): string {
  const iso = new Date(seconds * 1000).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}
