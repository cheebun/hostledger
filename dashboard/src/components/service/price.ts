import { formatMoney, type Term } from '@/lib/money'
import { strings } from '@/strings'

/** "$12.50 · Monthly": an amount in its own currency with its term, as every list and detail card shows a price. */
export function priceText(cents: number, currency: string, term: Term): string {
  return strings.service.priceTerm(formatMoney(cents, currency), strings.price.terms[term])
}
