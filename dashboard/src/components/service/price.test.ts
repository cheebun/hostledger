import { describe, expect, it } from 'vitest'
import { priceText } from './price'

describe('priceText', () => {
  it('shows the amount in its own currency with the term', () => {
    expect(priceText(1250, 'USD', 'monthly')).toBe('$12.50 · Monthly')
    expect(priceText(123_456_789, 'EUR', 'triennial')).toBe('€1,234,567.89 · Every 3 years')
    expect(priceText(0, 'USD', 'one_time')).toBe('$0.00 · One-time')
  })
})
