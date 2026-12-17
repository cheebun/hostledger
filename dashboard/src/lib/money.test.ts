import { describe, expect, it } from 'vitest'
import { centsToAmount, discountText, formatMoney, MAX_PRICE_CENTS, originalPriceState, parseAmount } from './money'

const ok = (cents: number) => ({ ok: true, cents })
const err = (error: string) => ({ ok: false, error })

describe('parseAmount', () => {
  it('reads a dot as the decimal mark, up to two places', () => {
    expect(parseAmount('12')).toEqual(ok(1200))
    expect(parseAmount('12.5')).toEqual(ok(1250))
    expect(parseAmount('12.50')).toEqual(ok(1250))
    expect(parseAmount('0.07')).toEqual(ok(7))
    expect(parseAmount('.5')).toEqual(ok(50))
    expect(parseAmount('12.')).toEqual(ok(1200))
    expect(parseAmount('0')).toEqual(ok(0))
    expect(parseAmount('007.10')).toEqual(ok(710))
  })

  it('ignores surrounding spaces', () => {
    expect(parseAmount('  9.99 ')).toEqual(ok(999))
  })

  it('accepts commas only as thousands groups', () => {
    expect(parseAmount('1,234.56')).toEqual(ok(123456))
    expect(parseAmount('1,234,567')).toEqual(ok(123456700))
    expect(parseAmount('1,250')).toEqual(ok(125000))
  })

  it('refuses a decimal comma instead of guessing', () => {
    expect(parseAmount('12,50')).toEqual(err('format'))
    expect(parseAmount('12,5')).toEqual(err('format'))
    expect(parseAmount('1.234,56')).toEqual(err('format'))
    expect(parseAmount('1,23,456')).toEqual(err('format'))
    expect(parseAmount(',123')).toEqual(err('format'))
  })

  it('refuses an empty amount', () => {
    expect(parseAmount('')).toEqual(err('required'))
    expect(parseAmount('   ')).toEqual(err('required'))
  })

  it('refuses negative amounts', () => {
    expect(parseAmount('-5')).toEqual(err('negative'))
    expect(parseAmount('-0.01')).toEqual(err('negative'))
    expect(parseAmount(' -1,234.56')).toEqual(err('negative'))
  })

  it('refuses more than two decimals instead of rounding', () => {
    expect(parseAmount('12.505')).toEqual(err('decimals'))
    expect(parseAmount('0.001')).toEqual(err('decimals'))
  })

  it('refuses anything else', () => {
    for (const text of ['abc', '12a', '1e3', '+5', '$5', '1 000', '.', '1..2', '0x10', 'Infinity', '١٢']) {
      expect(parseAmount(text), text).toEqual(err('format'))
    }
  })

  it('stops at the core limit without losing precision', () => {
    expect(parseAmount('10000000000')).toEqual(ok(MAX_PRICE_CENTS))
    expect(parseAmount('10,000,000,000.00')).toEqual(ok(MAX_PRICE_CENTS))
    expect(parseAmount('9999999999.99')).toEqual(ok(MAX_PRICE_CENTS - 1))
    expect(parseAmount('10000000000.01')).toEqual(err('tooLarge'))
    expect(parseAmount('99999999999999999999999')).toEqual(err('tooLarge'))
  })
})

describe('centsToAmount', () => {
  it('writes cents the way parseAmount reads them', () => {
    expect(centsToAmount(0)).toBe('0.00')
    expect(centsToAmount(7)).toBe('0.07')
    expect(centsToAmount(1250)).toBe('12.50')
    expect(centsToAmount(-1250)).toBe('-12.50')
    expect(centsToAmount(MAX_PRICE_CENTS)).toBe('10000000000.00')
    for (const cents of [0, 1, 99, 100, 123456, MAX_PRICE_CENTS]) {
      expect(parseAmount(centsToAmount(cents))).toEqual(ok(cents))
    }
  })
})

describe('formatMoney', () => {
  it('formats en-US with two decimals for every currency', () => {
    expect(formatMoney(123456, 'USD')).toBe('$1,234.56')
    expect(formatMoney(5, 'EUR')).toBe('€0.05')
    expect(formatMoney(1000, 'GBP')).toBe('£10.00')
    expect(formatMoney(150000, 'JPY')).toBe('¥1,500.00')
    expect(formatMoney(0, 'CNY')).toBe('CN¥0.00')
    expect(formatMoney(-1999, 'USD')).toBe('-$19.99')
  })

  it('keeps every digit of large amounts', () => {
    expect(formatMoney(MAX_PRICE_CENTS - 1, 'USD')).toBe('$9,999,999,999.99')
    expect(formatMoney(Number.MAX_SAFE_INTEGER, 'USD')).toBe('$90,071,992,547,409.91')
  })

  it('shows a code with no symbol as the code', () => {
    expect(formatMoney(100, 'CHF').replace(/\s/g, ' ')).toBe('CHF 1.00')
  })
})

describe('originalPriceState', () => {
  it('is empty with no part, complete with all three, partial otherwise', () => {
    expect(originalPriceState({ amount: '', currency: '', term: '' })).toBe('empty')
    expect(originalPriceState({ amount: '  ', currency: '', term: '' })).toBe('empty')
    expect(originalPriceState({ amount: '10', currency: 'USD', term: 'annual' })).toBe('complete')
    expect(originalPriceState({ amount: '10', currency: '', term: '' })).toBe('partial')
    expect(originalPriceState({ amount: '', currency: 'USD', term: '' })).toBe('partial')
    expect(originalPriceState({ amount: '', currency: '', term: 'monthly' })).toBe('partial')
    expect(originalPriceState({ amount: '10', currency: 'USD', term: '' })).toBe('partial')
    expect(originalPriceState({ amount: '', currency: 'USD', term: 'monthly' })).toBe('partial')
  })
})

describe('discountText', () => {
  it('shows percent off and what is saved', () => {
    expect(discountText({ ratio_bp: 4200, off_percent: 58, savings_cents: 12000, savings: 'yearly' }, 'USD')).toEqual({
      label: '58 % off',
      savings: 'saves $120.00 a year',
    })
    expect(discountText({ ratio_bp: 4000, off_percent: 60, savings_cents: 6000, savings: 'one_time' }, 'EUR')).toEqual({
      label: '60 % off',
      savings: 'saves €60.00 once',
    })
  })

  it('shows a price increase as such', () => {
    expect(discountText({ ratio_bp: 12500, off_percent: -25, savings_cents: -3000, savings: 'yearly' }, 'USD')).toEqual({
      label: '25 % more',
      savings: 'costs $30.00 more a year',
    })
    expect(discountText({ ratio_bp: 11000, off_percent: -10, savings_cents: -500, savings: 'one_time' }, 'USD')).toEqual({
      label: '10 % more',
      savings: 'costs $5.00 more once',
    })
  })
})
