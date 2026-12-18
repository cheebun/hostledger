import { describe, expect, it } from 'vitest'
import { strings } from '@/strings'
import { checkDomainName, defaultValues, formErrors, toForm, toRequest, type DomainFormValues } from './form'
import { Domain } from './schemas'

const D = strings.domains
const E = strings.service.errors

/** A full `GET /api/domains/{id}` body, as the core sends it. */
const response = {
  id: 4,
  name: 'bücher.example',
  suffix: 'example',
  registrar: { id: 2, name: 'Porkbun' },
  ns1: 'ns1.example.net',
  ns2: 'ns2.example.net',
  ns3: null,
  price_cents: 1099,
  currency: 'USD',
  term: 'annual',
  next_due_date: '2027-03-31',
  auto_renew: true,
  original_price_cents: 1599,
  original_currency: 'USD',
  original_term: 'annual',
  active: false,
  owned_since: '2020-02-29',
  labels: [{ id: 9, name: 'personal' }],
  ips: ['198.51.100.7', '2001:db8::1'],
  notes: 'line one\nline two',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_100,
  display_currency: 'USD',
  monthly_cents: 92,
  yearly_cents: 1099,
  discount: { ratio_bp: 6873, off_percent: 31, savings_cents: 500, savings: 'yearly' },
}

function filled(): DomainFormValues {
  return {
    ...defaultValues(),
    name: 'example.com',
    registrar: { id: 2, name: 'Porkbun' },
    price: { amount: '10.99', currency: 'USD', term: 'annual' },
  }
}

// `n` labels of `len` characters each, joined by dots.
function labelsOf(len: number, n: number): string {
  return Array.from({ length: n }, () => 'a'.repeat(len)).join('.')
}

describe('checkDomainName', () => {
  // The core's case table (`domains::model::tests::name_case_table`), one for one.
  const l63 = 'a'.repeat(63)
  const l64 = 'a'.repeat(64)
  const n253 = `${labelsOf(63, 3)}.${'b'.repeat(61)}`
  const n254 = `${labelsOf(63, 3)}.${'b'.repeat(62)}`
  const good: [string, string][] = [
    ['example.com', 'example.com'],
    ['  Example.COM  ', 'example.com'],
    ['example.com.', 'example.com'],
    ['Bücher.Example.', 'bücher.example'],
    ['xn--bcher-kva.example', 'xn--bcher-kva.example'],
    ['例子.测试', '例子.测试'],
    ['a-b.co.uk', 'a-b.co.uk'],
    ['1.2.3.4a', '1.2.3.4a'],
    ['123.example', '123.example'],
    [`${l63}.com`, `${l63}.com`],
    [n253, n253],
    ['x.y', 'x.y'],
  ]
  const bad = [
    'example',
    'example.',
    '.example.com',
    'example..com',
    'example.com..',
    '-example.com',
    'example-.com',
    'example.-com',
    'example.com-',
    'exa_mple.com',
    'exa mple.com',
    'example.com/',
    '*.example.com',
    '203.0.113.4',
    'example.123',
    `${l64}.com`,
    n254,
  ]

  it('has the core table sizes', () => {
    expect(n253).toHaveLength(253)
    expect([good.length, bad.length]).toEqual([12, 17])
  })

  it.each(good)('accepts %j as %j', (raw, stored) => {
    expect(checkDomainName(raw)).toEqual({ ok: true, name: stored })
  })

  it.each(bad)('refuses %j', (raw) => {
    expect(checkDomainName(raw)).toEqual({ ok: false, error: D.errors.name })
  })

  it('trims and counts like the core: Unicode whitespace, characters not UTF-16 units', () => {
    // U+3000 and U+0085 are White_Space to Rust; JS `trim` keeps U+0085.
    expect(checkDomainName('\u3000example.com\u0085')).toEqual({ ok: true, name: 'example.com' })
    // 63 astral characters are 126 UTF-16 units but one valid label.
    const astral = '𝒜'.repeat(63)
    expect(checkDomainName(`${astral}.com`)).toEqual({ ok: true, name: `${astral}.com` })
    // A last label of other-script digits is still all digits.
    expect(checkDomainName('example.١٢٣').ok).toBe(false)
  })
})

describe('Domain schema', () => {
  it('parses a full response and drops unknown fields', () => {
    const parsed = Domain.parse({ ...response, extra: 1 })
    expect(parsed).toEqual(response)
  })

  it('accepts the nulls of a one_time, unconverted domain without extras', () => {
    const bare = {
      ...response,
      ns1: null,
      ns2: null,
      term: 'one_time',
      next_due_date: null,
      auto_renew: false,
      original_price_cents: null,
      original_currency: null,
      original_term: null,
      owned_since: null,
      monthly_cents: null,
      yearly_cents: null,
      discount: null,
    }
    expect(Domain.parse(bare)).toEqual(bare)
  })

  it('refuses a missing registrar', () => {
    expect(Domain.safeParse({ ...response, registrar: null }).success).toBe(false)
  })
})

describe('defaultValues', () => {
  it('starts active, Annual in USD, without auto-renew, and nothing chosen', () => {
    expect(defaultValues()).toEqual({
      name: '',
      registrar: null,
      ns1: '',
      ns2: '',
      ns3: '',
      price: { amount: '', currency: 'USD', term: 'annual' },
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
    expect(toForm(Domain.parse(response))).toEqual({
      name: 'bücher.example',
      registrar: { id: 2, name: 'Porkbun' },
      ns1: 'ns1.example.net',
      ns2: 'ns2.example.net',
      ns3: '',
      price: { amount: '10.99', currency: 'USD', term: 'annual' },
      next_due_date: '2027-03-31',
      auto_renew: true,
      original: { amount: '15.99', currency: 'USD', term: 'annual' },
      active: false,
      owned_since: '2020-02-29',
      labels: [{ id: 9, name: 'personal' }],
      ips: ['198.51.100.7', '2001:db8::1'],
      ip_text: '',
      notes: 'line one\nline two',
    })
  })
})

describe('toRequest', () => {
  it('maps the form to the API body, names normalised, empty NS as null, never promo / flash / keep / initial', () => {
    const r = toRequest({
      ...filled(),
      name: ' Example.COM. ',
      ns1: 'NS1.Example.NET',
      ns2: '  ',
      ns3: '',
      next_due_date: '2027-03-31',
      auto_renew: true,
      owned_since: '2020-02-29',
      labels: [{ id: 9, name: 'personal' }],
      ips: ['198.51.100.7'],
      notes: 'n',
    })
    expect(r).toEqual({
      ok: true,
      body: {
        name: 'example.com',
        registrar_id: 2,
        ns1: 'ns1.example.net',
        ns2: null,
        ns3: null,
        price_cents: 1099,
        currency: 'USD',
        term: 'annual',
        next_due_date: '2027-03-31',
        auto_renew: true,
        original_price_cents: null,
        original_currency: null,
        original_term: null,
        active: true,
        owned_since: '2020-02-29',
        labels: [9],
        ips: ['198.51.100.7'],
        notes: 'n',
      },
    })
  })

  it('reports every missing required field at once, in words', () => {
    const r = toRequest({ ...defaultValues(), price: { amount: '', currency: '', term: '' } })
    expect(r).toEqual({
      ok: false,
      errors: {
        name: D.errors.required.name,
        registrar: D.errors.required.registrar,
        'price.amount': strings.price.amountErrors.required,
        'price.currency': E.required.currency,
        'price.term': E.required.term,
      },
    })
  })

  it('reports an invalid name and each invalid nameserver under its own input', () => {
    const r = toRequest({ ...filled(), name: 'localhost', ns1: 'ns1.example.net', ns2: '203.0.113.4', ns3: 'ns3' })
    expect(r).toEqual({ ok: false, errors: { name: D.errors.name, ns2: D.errors.name, ns3: D.errors.name } })
  })

  it('adds a valid typed IP and refuses a malformed one under the IP input', () => {
    const ok = toRequest({ ...filled(), ip_text: ' 2001:DB8::1 ' })
    expect(ok.ok && ok.body.ips).toEqual(['2001:db8::1'])
    expect(toRequest({ ...filled(), ip_text: '10.0.0.1/24' })).toEqual({ ok: false, errors: { ip_text: E.ip } })
  })

  it('round-trips a response through the form to an equivalent body', () => {
    const r = toRequest(toForm(Domain.parse(response)))
    expect(r.ok && r.body).toMatchObject({
      name: response.name,
      registrar_id: 2,
      ns1: response.ns1,
      ns2: response.ns2,
      ns3: null,
      price_cents: 1099,
      original_price_cents: 1599,
      active: false,
      labels: [9],
      ips: response.ips,
      notes: response.notes,
    })
  })
})

describe('formErrors', () => {
  it("maps the domain's 422 keys to form paths and its messages to words", () => {
    expect(
      formErrors({
        name: 'already exists',
        registrar_id: 'unknown provider',
        ns1: 'not a valid domain name',
        ns3: 'not a valid domain name',
        price_cents: 'must not be negative',
        'ips.0': 'must be an IPv4 or IPv6 address',
        labels: 'unknown label',
      }),
    ).toEqual({
      name: D.errors.core['already exists'],
      registrar: D.errors.core['unknown provider'],
      ns1: D.errors.name,
      ns3: D.errors.name,
      'price.amount': E.core['must not be negative'],
      'ips.0': E.core['must be an IPv4 or IPv6 address'],
      labels: E.core['unknown label'],
    })
  })

  it('puts "required" in the words of each field', () => {
    expect(formErrors({ name: 'required', registrar_id: 'required', currency: 'required' })).toEqual({
      name: D.errors.required.name,
      registrar: D.errors.required.registrar,
      'price.currency': E.required.currency,
    })
  })
})
