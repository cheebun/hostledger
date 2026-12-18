import { describe, expect, it } from 'vitest'
import { strings } from '@/strings'
import { defaultValues, formErrors, toForm, toRequest, type MiscFormValues } from './form'
import { Misc } from './schemas'

const M = strings.misc
const E = strings.service.errors

/** A full `GET /api/misc/{id}` body, as the core sends it. */
const response = {
  id: 7,
  name: 'Backup 1 TB',
  provider: { id: 3, name: 'Hetzner' },
  price_cents: 500,
  currency: 'EUR',
  term: 'monthly',
  next_due_date: '2027-01-15',
  auto_renew: true,
  original_price_cents: 800,
  original_currency: 'EUR',
  original_term: 'monthly',
  active: false,
  owned_since: '2023-06-01',
  labels: [{ id: 9, name: 'backup' }],
  ips: ['198.51.100.7'],
  notes: 'line one\nline two',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_100,
  display_currency: 'USD',
  monthly_cents: 540,
  yearly_cents: 6480,
  discount: { ratio_bp: 6250, off_percent: 38, savings_cents: 3600, savings: 'yearly' },
}

function filled(): MiscFormValues {
  return { ...defaultValues(), name: 'Backup', price: { amount: '5', currency: 'EUR', term: 'monthly' } }
}

describe('Misc schema', () => {
  it('parses a full response and drops unknown fields', () => {
    expect(Misc.parse({ ...response, extra: 1 })).toEqual(response)
  })

  it('accepts a service without a provider', () => {
    const bare = { ...response, provider: null, discount: null, monthly_cents: null, yearly_cents: null }
    expect(Misc.parse(bare)).toEqual(bare)
  })
})

describe('defaultValues', () => {
  it('starts active, Monthly in USD, without a provider, and nothing chosen', () => {
    expect(defaultValues()).toEqual({
      name: '',
      provider: null,
      price: { amount: '', currency: 'USD', term: 'monthly' },
      next_due_date: '',
      auto_renew: false,
      original: { amount: '', currency: '', term: '' },
      active: true,
      owned_since: '',
      labels: [],
      ips: [],
      ip_text: '',
      notes: '',
    })
  })
})

describe('toForm', () => {
  it('prefills every field from a response, nulls as empty inputs', () => {
    expect(toForm(Misc.parse(response))).toEqual({
      name: 'Backup 1 TB',
      provider: { id: 3, name: 'Hetzner' },
      price: { amount: '5.00', currency: 'EUR', term: 'monthly' },
      next_due_date: '2027-01-15',
      auto_renew: true,
      original: { amount: '8.00', currency: 'EUR', term: 'monthly' },
      active: false,
      owned_since: '2023-06-01',
      labels: [{ id: 9, name: 'backup' }],
      ips: ['198.51.100.7'],
      ip_text: '',
      notes: 'line one\nline two',
    })
  })

  it('keeps a missing provider as none', () => {
    expect(toForm(Misc.parse({ ...response, provider: null })).provider).toBeNull()
  })
})

describe('toRequest', () => {
  it('maps the form to the API body, never promo / flash / keep / initial', () => {
    const r = toRequest({
      ...filled(),
      name: '  Backup 1 TB ',
      provider: { id: 3, name: 'Hetzner' },
      next_due_date: '2027-01-15',
      auto_renew: true,
      owned_since: '2023-06-01',
      labels: [{ id: 9, name: 'backup' }],
      ips: ['198.51.100.7'],
      notes: 'n',
    })
    expect(r).toEqual({
      ok: true,
      body: {
        name: '  Backup 1 TB ',
        provider_id: 3,
        price_cents: 500,
        currency: 'EUR',
        term: 'monthly',
        next_due_date: '2027-01-15',
        auto_renew: true,
        original_price_cents: null,
        original_currency: null,
        original_term: null,
        active: true,
        owned_since: '2023-06-01',
        labels: [9],
        ips: ['198.51.100.7'],
        notes: 'n',
      },
    })
  })

  it('sends no provider as a null provider_id', () => {
    const r = toRequest(filled())
    expect(r.ok && r.body.provider_id).toBeNull()
  })

  it('reports every missing required field at once, in words; the provider is not required', () => {
    const r = toRequest({ ...defaultValues(), name: '   ', price: { amount: '', currency: '', term: '' } })
    expect(r).toEqual({
      ok: false,
      errors: {
        name: M.errors.required.name,
        'price.amount': strings.price.amountErrors.required,
        'price.currency': E.required.currency,
        'price.term': E.required.term,
      },
    })
  })

  it('adds a valid typed IP and refuses a malformed one under the IP input', () => {
    const ok = toRequest({ ...filled(), ip_text: ' 2001:DB8::1 ' })
    expect(ok.ok && ok.body.ips).toEqual(['2001:db8::1'])
    expect(toRequest({ ...filled(), ip_text: '10.0.0.1/24' })).toEqual({ ok: false, errors: { ip_text: E.ip } })
  })

  it('round-trips a response through the form to an equivalent body, with or without a provider', () => {
    const r = toRequest(toForm(Misc.parse(response)))
    expect(r.ok && r.body).toMatchObject({
      name: response.name,
      provider_id: 3,
      price_cents: 500,
      original_price_cents: 800,
      active: false,
      labels: [9],
      ips: response.ips,
      notes: response.notes,
    })
    const none = toRequest(toForm(Misc.parse({ ...response, provider: null })))
    expect(none.ok && none.body.provider_id).toBeNull()
  })
})

describe('formErrors', () => {
  it("maps the service's 422 keys to form paths and its messages to words", () => {
    expect(
      formErrors({
        name: 'must be at most 255 characters',
        provider_id: 'unknown provider',
        price_cents: 'must not be negative',
        'ips.0': 'must be an IPv4 or IPv6 address',
        labels: 'unknown label',
      }),
    ).toEqual({
      name: E.core['must be at most 255 characters'],
      provider: M.errors.core['unknown provider'],
      'price.amount': E.core['must not be negative'],
      'ips.0': E.core['must be an IPv4 or IPv6 address'],
      labels: E.core['unknown label'],
    })
  })

  it('puts "required" in the words of each field', () => {
    expect(formErrors({ name: 'required', currency: 'required' })).toEqual({
      name: M.errors.required.name,
      'price.currency': E.required.currency,
    })
  })
})
