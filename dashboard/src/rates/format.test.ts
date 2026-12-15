import { describe, expect, it } from 'vitest'
import { formatUtc, trimRate } from './format'

describe('trimRate', () => {
  it('cuts to 4 decimals without rounding and pads short fractions', () => {
    expect(trimRate('0.9213456789')).toBe('0.9213')
    expect(trimRate('155.9999999999')).toBe('155.9999')
    expect(trimRate('1.0000000000')).toBe('1.0000')
    expect(trimRate('7.1')).toBe('7.1000')
    expect(trimRate('12')).toBe('12.0000')
  })
})

describe('formatUtc', () => {
  it('formats Unix seconds in UTC to the minute', () => {
    expect(formatUtc(1765881296)).toBe('2025-12-16 10:34 UTC')
    expect(formatUtc(1765843200)).toBe('2025-12-16 00:00 UTC')
    expect(formatUtc(0)).toBe('1970-01-01 00:00 UTC')
  })
})
