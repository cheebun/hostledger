import { describe, expect, it } from 'vitest'
import { strings } from '@/strings'
import {
  attachRequest,
  attachToForm,
  defaultAttach,
  defaultPrice,
  formErrors,
  priceRequest,
  priceToForm,
  unplacedErrors,
  type FormErrors,
  type PriceValues,
} from './form'

const E = strings.servers.errors

/** The price fields of an item response, as every service type sends them. */
const item = {
  price_cents: 1250,
  currency: 'EUR',
  term: 'annual' as const,
  next_due_date: '2027-01-15',
  auto_renew: true,
  original_price_cents: 2000,
  original_currency: 'EUR',
  original_term: 'annual' as const,
  labels: [{ id: 4, name: 'prod' }],
  ips: ['192.0.2.1'],
  notes: 'n',
}

describe('defaults', () => {
  it('start with the given term in USD, no due date, no auto-renew, no original price', () => {
    expect(defaultPrice('annual')).toEqual({
      price: { amount: '', currency: 'USD', term: 'annual' },
      next_due_date: '',
      auto_renew: false,
      original: { amount: '', currency: '', term: '' },
    })
  })

  it('start with nothing attached, in fresh lists', () => {
    expect(defaultAttach()).toEqual({ labels: [], ips: [], ip_text: '', notes: '' })
    defaultAttach().labels.push({ id: 1, name: 'x' })
    expect(defaultAttach().labels).toEqual([])
  })
})

describe('price ↔ request', () => {
  it('prefills from an item and maps back to the same fields', () => {
    const v = priceToForm(item)
    expect(v).toEqual({
      price: { amount: '12.50', currency: 'EUR', term: 'annual' },
      next_due_date: '2027-01-15',
      auto_renew: true,
      original: { amount: '20.00', currency: 'EUR', term: 'annual' },
    })
    const errors: FormErrors = {}
    expect(priceRequest(v, errors)).toEqual({
      price_cents: 1250,
      currency: 'EUR',
      term: 'annual',
      next_due_date: '2027-01-15',
      auto_renew: true,
      original_price_cents: 2000,
      original_currency: 'EUR',
      original_term: 'annual',
    })
    expect(errors).toEqual({})
  })

  it('maps an empty original price and due date to nulls, and one_time never auto-renews', () => {
    const v: PriceValues = { ...defaultPrice('one_time'), auto_renew: true }
    v.price.amount = '5'
    expect(priceRequest(v, {})).toMatchObject({
      price_cents: 500,
      auto_renew: false,
      next_due_date: null,
      original_price_cents: null,
      original_currency: null,
      original_term: null,
    })
  })

  it('records every missing or unreadable part under its form path', () => {
    const errors: FormErrors = {}
    const r = priceRequest(
      {
        ...defaultPrice('monthly'),
        price: { amount: '', currency: '', term: '' },
        original: { amount: '-1', currency: 'EUR', term: 'monthly' },
      },
      errors,
    )
    expect(r.price_cents).toBeNull()
    expect(errors).toEqual({
      'price.amount': strings.price.amountErrors.required,
      'price.currency': E.required.currency,
      'price.term': E.required.term,
      'original.amount': strings.price.amountErrors.negative,
    })
  })
})

describe('labels / IPs / notes ↔ request', () => {
  it('prefills from an item and sends label ids, IPs and notes', () => {
    const v = attachToForm(item)
    expect(v).toEqual({ labels: [{ id: 4, name: 'prod' }], ips: ['192.0.2.1'], ip_text: '', notes: 'n' })
    expect(attachRequest(v, {})).toEqual({ labels: [4], ips: ['192.0.2.1'], notes: 'n' })
  })

  it('adds a typed IP in canonical form, or records why it cannot', () => {
    expect(attachRequest({ ...defaultAttach(), ips: ['192.0.2.1'], ip_text: ' 2001:DB8::1 ' }, {}).ips).toEqual([
      '192.0.2.1',
      '2001:db8::1',
    ])
    const errors: FormErrors = {}
    expect(attachRequest({ ...defaultAttach(), ip_text: '10.0.0.1/24' }, errors).ips).toEqual([])
    expect(errors).toEqual({ ip_text: E.ip })
  })
})

describe('formErrors', () => {
  const own = {
    path: (key: string) => (key === 'registrar_id' ? 'registrar' : key),
    required: (path: string) => (path === 'name' ? 'Enter a name.' : undefined),
  }

  it('maps the shared keys to form paths and words, and leaves the rest to the type', () => {
    expect(
      formErrors(
        {
          price_cents: 'required',
          currency: 'required',
          term: 'unknown term',
          original_price_cents: 'is too large',
          original_currency: 'required',
          original_term: 'required with the other parts of this price',
          'ips.0': 'duplicate',
          name: 'required',
          registrar_id: 'unknown registrar',
          other: 'required',
          ram_mb: 'must be between 1 and 64',
          toString: 'required',
        },
        own,
      ),
    ).toEqual({
      'price.amount': strings.price.amountErrors.required,
      'price.currency': E.required.currency,
      'price.term': E.core['unknown term'],
      'original.amount': strings.price.amountErrors.tooLarge,
      'original.currency': E.required.other,
      'original.term': E.core['required with the other parts of this price'],
      'ips.0': E.ipDuplicate,
      name: 'Enter a name.',
      registrar: 'unknown registrar',
      other: E.required.other,
      ram_mb: E.count(64),
      toString: E.required.other,
    })
  })
})

describe('unplacedErrors', () => {
  it('lists the errors no shared or own input shows, as key and message', () => {
    const errors = { 'price.amount': 'a', 'ips.2': 'b', ip_text: 'c', notes: 'd', name: 'e', zone: 'f', x: 'g' }
    expect(unplacedErrors(errors, /^name$/)).toBe('zone f, x g')
    expect(unplacedErrors({ name: 'e', labels: 'h' }, /^name$/)).toBe('')
  })
})
