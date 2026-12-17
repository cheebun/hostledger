import { describe, expect, it } from 'vitest'
import { strings } from '@/strings'
import {
  applyFlash,
  checkIp,
  clearErrors,
  defaultValues,
  formErrors,
  fromMb,
  newDisk,
  parseCount,
  parseSize,
  toForm,
  toRequest,
  type ServerFormValues,
} from './form'
import { Server } from './schemas'

const E = strings.servers.errors
const GB = 1024
const TB = 1024 * 1024

/** A full `GET /api/servers/{id}` body, as the core sends it. */
const response = {
  id: 7,
  hostname: 'fra1.example.net',
  plan: 'VPS 4',
  provider: { id: 1, name: 'Hetzner' },
  location: { id: 2, name: 'Falkenstein' },
  os: { id: 3, name: 'Debian 13' },
  virt: 'kvm',
  cpu_cores: 4,
  cpu_model: 'EPYC 9454P',
  ram_mb: 8 * GB,
  disks: [
    { size_mb: 160 * GB, media: 'nvme' },
    { size_mb: 1536, media: 'hdd' },
  ],
  bandwidth_mb: 20 * TB,
  port_speed_mbps: 1000,
  network_type: 'dual',
  price_cents: 1250,
  currency: 'EUR',
  term: 'monthly',
  next_due_date: '2027-01-15',
  auto_renew: true,
  original_price_cents: 2000,
  original_currency: 'EUR',
  original_term: 'monthly',
  initial_price_cents: 999,
  initial_currency: 'EUR',
  promo: true,
  flash: true,
  keep: false,
  active: true,
  transferrable: true,
  owned_since: '2024-03-01',
  show_public: false,
  labels: [
    { id: 11, name: 'backup' },
    { id: 10, name: 'prod' },
  ],
  ips: ['203.0.113.4', '2001:db8::1'],
  notes: 'line one\nline two',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_100,
  display_currency: 'USD',
  monthly_cents: 1350,
  yearly_cents: 16200,
  discount: { ratio_bp: 6250, off_percent: 38, savings_cents: 9000, savings: 'yearly' },
  initial_change_bp: 2513,
}

const filled = (): ServerFormValues => ({
  ...defaultValues(),
  hostname: 'fra1.example.net',
  provider: { id: 1, name: 'Hetzner' },
  location: { id: 2, name: 'Falkenstein' },
  os: { id: 3, name: 'Debian 13' },
  price: { amount: '12.50', currency: 'EUR', term: 'monthly' },
})

describe('Server schema', () => {
  it('parses a full response and drops unknown fields', () => {
    const parsed = Server.parse({ ...response, extra: 1 })
    expect(parsed.disks[1]).toEqual({ size_mb: 1536, media: 'hdd' })
    expect('extra' in parsed).toBe(false)
  })

  it('accepts the nulls of a one_time, unconverted server without extras', () => {
    const bare = {
      ...response,
      term: 'one_time',
      plan: null,
      cpu_cores: null,
      cpu_model: null,
      ram_mb: null,
      bandwidth_mb: null,
      port_speed_mbps: null,
      network_type: null,
      next_due_date: null,
      original_price_cents: null,
      original_currency: null,
      original_term: null,
      initial_price_cents: null,
      initial_currency: null,
      owned_since: null,
      monthly_cents: null,
      yearly_cents: null,
      discount: null,
      initial_change_bp: null,
    }
    expect(Server.safeParse(bare).success).toBe(true)
  })

  it('refuses an unknown virtualization type or a fractional amount', () => {
    expect(Server.safeParse({ ...response, virt: 'xen' }).success).toBe(false)
    expect(Server.safeParse({ ...response, price_cents: 12.5 }).success).toBe(false)
  })
})

describe('defaultValues', () => {
  it('starts active, kept, KVM, without auto-renew, and nothing chosen', () => {
    const v = defaultValues()
    expect([v.active, v.keep, v.auto_renew, v.promo, v.flash, v.transferrable, v.show_public]).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ])
    expect(v.virt).toBe('kvm')
    expect([v.provider, v.location, v.os]).toEqual([null, null, null])
    expect([v.disks, v.labels, v.ips]).toEqual([[], [], []])
    expect(v.price).toEqual({ amount: '', currency: 'USD', term: 'monthly' })
  })

  it('returns fresh lists each time', () => {
    defaultValues().ips.push('192.0.2.1')
    expect(defaultValues().ips).toEqual([])
  })
})

describe('sizes', () => {
  it('reads MB, GB and TB as 1024-based whole MB', () => {
    expect(parseSize('512', 'MB')).toEqual({ ok: true, mb: 512 })
    expect(parseSize(' 2 ', 'GB')).toEqual({ ok: true, mb: 2048 })
    expect(parseSize('1.5', 'GB')).toEqual({ ok: true, mb: 1536 })
    expect(parseSize('1', 'TB')).toEqual({ ok: true, mb: TB })
    expect(parseSize('0.25', 'TB')).toEqual({ ok: true, mb: 256 * GB })
  })

  it('reads an empty size as none', () => {
    expect(parseSize('  ', 'GB')).toEqual({ ok: true, mb: null })
  })

  it('refuses text, signs, fractions of a MB and sizes outside 1 MB to 2^40 MB', () => {
    for (const [text, unit] of [
      ['abc', 'GB'],
      ['-1', 'GB'],
      ['1e3', 'MB'],
      ['1,5', 'GB'],
      ['.', 'GB'],
      ['0.5', 'MB'],
      ['0.001', 'GB'],
    ] as const) {
      expect(parseSize(text, unit), `${text} ${unit}`).toEqual({ ok: false, error: E.size })
    }
    expect(parseSize('0', 'GB')).toEqual({ ok: false, error: E.sizeRange })
    expect(parseSize('1048576', 'TB')).toEqual({ ok: true, mb: 2 ** 40 })
    expect(parseSize('1048576.001', 'TB')).toEqual({ ok: false, error: E.sizeRange })
    expect(parseSize('99999999999999999999', 'TB')).toEqual({ ok: false, error: E.sizeRange })
  })

  it('shows MB in the largest unit that keeps it exact with at most two decimals', () => {
    expect(fromMb(512)).toEqual({ value: '512', unit: 'MB' })
    expect(fromMb(2048)).toEqual({ value: '2', unit: 'GB' })
    expect(fromMb(1536)).toEqual({ value: '1.5', unit: 'GB' })
    expect(fromMb(1000)).toEqual({ value: '1000', unit: 'MB' })
    expect(fromMb(TB)).toEqual({ value: '1', unit: 'TB' })
    expect(fromMb(TB + 512 * GB)).toEqual({ value: '1.5', unit: 'TB' })
    expect(fromMb(2 ** 40)).toEqual({ value: '1048576', unit: 'TB' })
  })

  it('round-trips every size through the form', () => {
    for (const mb of [1, 512, 1000, 1023, 1024, 1536, 1100, 160 * GB, TB, TB + 1, 20 * TB, 2 ** 40]) {
      const { value, unit } = fromMb(mb)
      expect(parseSize(value, unit), `${mb} MB`).toEqual({ ok: true, mb })
    }
  })
})

describe('newDisk', () => {
  it("starts in GB on SSD, then repeats the last row's unit and media", () => {
    expect(newDisk([])).toEqual({ size: '', unit: 'GB', media: 'ssd' })
    expect(
      newDisk([
        { size: '1', unit: 'GB', media: 'ssd' },
        { size: '2', unit: 'TB', media: 'hdd' },
      ]),
    ).toEqual({ size: '', unit: 'TB', media: 'hdd' })
  })
})

describe('parseCount', () => {
  it('reads a whole number in range, empty as none', () => {
    expect(parseCount('4', 4096)).toEqual({ ok: true, value: 4 })
    expect(parseCount(' ', 4096)).toEqual({ ok: true, value: null })
    expect(parseCount('4096', 4096)).toEqual({ ok: true, value: 4096 })
  })

  it('refuses anything else with the range in the message', () => {
    for (const text of ['0', '4097', '1.5', '-2', 'four', '99999999999999999999']) {
      expect(parseCount(text, 4096), text).toEqual({ ok: false, error: E.count(4096) })
    }
  })
})

describe('applyFlash', () => {
  it('checking Flash checks Promo; unchecking Flash leaves Promo on', () => {
    expect(applyFlash({ promo: false, flash: false }, true)).toEqual({ promo: true, flash: true })
    expect(applyFlash({ promo: true, flash: true }, false)).toEqual({ promo: true, flash: false })
    expect(applyFlash({ promo: false, flash: false }, false)).toEqual({ promo: false, flash: false })
  })
})

describe('checkIp', () => {
  it('accepts IPv4 and IPv6, trimmed, and returns the canonical form', () => {
    expect(checkIp(' 203.0.113.4 ', [])).toEqual({ ok: true, ip: '203.0.113.4' })
    expect(checkIp('2001:DB8:0::1', [])).toEqual({ ok: true, ip: '2001:db8::1' })
    expect(checkIp('2001:0db8:0000:0000:0000:0000:0000:0001', [])).toEqual({ ok: true, ip: '2001:db8::1' })
    expect(checkIp('::', [])).toEqual({ ok: true, ip: '::' })
    expect(checkIp('::1', [])).toEqual({ ok: true, ip: '::1' })
    expect(checkIp('1::', [])).toEqual({ ok: true, ip: '1::' })
    expect(checkIp('1:2:3:4:5:6:7::', [])).toEqual({ ok: true, ip: '1:2:3:4:5:6:7:0' })
    expect(checkIp('2001:db8:0:0:1:0:0:1', [])).toEqual({ ok: true, ip: '2001:db8::1:0:0:1' })
    expect(checkIp('2001:db8:0:1:1:1:1:1', [])).toEqual({ ok: true, ip: '2001:db8:0:1:1:1:1:1' })
    expect(checkIp('::FFFF:192.0.2.1', [])).toEqual({ ok: true, ip: '::ffff:192.0.2.1' })
    expect(checkIp('::ffff:c000:0201', [])).toEqual({ ok: true, ip: '::ffff:192.0.2.1' })
    expect(checkIp('64:ff9b::192.0.2.1', [])).toEqual({ ok: true, ip: '64:ff9b::c000:201' })
  })

  it('refuses prefixes, ports, zones, brackets, short or leading-zero IPv4 and malformed IPv6', () => {
    for (const text of [
      '',
      'example.com',
      '203.0.113.4/32',
      '203.0.113.4:22',
      '203.0.113',
      '203.0.113.256',
      '203.0.113.04',
      '127.1',
      '0x7f.0.0.1',
      '[2001:db8::1]',
      'fe80::1%eth0',
      '2001:db8::1/64',
      '2001:db8:::1',
      '1::2::3',
      '1:2:3:4:5:6:7:8:9',
      '1:2:3:4::5:6:7:8',
      '1:2:3:4:5:6:7',
      ':1:2:3:4:5:6:7',
      '12345::1',
      '::1.2.3.4.5',
      '1.2.3.4::',
    ]) {
      expect(checkIp(text, []), text).toEqual({ ok: false, error: E.ip })
    }
  })

  it('refuses an address already in the list after canonicalising', () => {
    expect(checkIp('2001:DB8:0::1', ['203.0.113.4', '2001:db8::1'])).toEqual({ ok: false, error: E.ipDuplicate })
    expect(checkIp('203.0.113.4', ['203.0.113.4'])).toEqual({ ok: false, error: E.ipDuplicate })
  })
})

describe('toForm', () => {
  it('prefills every field from a response', () => {
    const v = toForm(Server.parse(response))
    expect(v).toMatchObject({
      hostname: 'fra1.example.net',
      plan: 'VPS 4',
      provider: { id: 1, name: 'Hetzner' },
      virt: 'kvm',
      cpu_cores: '4',
      cpu_model: 'EPYC 9454P',
      ram: { value: '8', unit: 'GB' },
      disks: [
        { size: '160', unit: 'GB', media: 'nvme' },
        { size: '1.5', unit: 'GB', media: 'hdd' },
      ],
      bandwidth: { value: '20', unit: 'TB' },
      port_speed_mbps: '1000',
      network_type: 'dual',
      price: { amount: '12.50', currency: 'EUR', term: 'monthly' },
      next_due_date: '2027-01-15',
      auto_renew: true,
      original: { amount: '20.00', currency: 'EUR', term: 'monthly' },
      initial: { amount: '9.99', currency: 'EUR' },
      promo: true,
      flash: true,
      keep: false,
      transferrable: true,
      owned_since: '2024-03-01',
      labels: [
        { id: 11, name: 'backup' },
        { id: 10, name: 'prod' },
      ],
      ips: ['203.0.113.4', '2001:db8::1'],
      ip_text: '',
      notes: 'line one\nline two',
    })
  })

  it('maps nulls to empty inputs', () => {
    const v = toForm(
      Server.parse({
        ...response,
        plan: null,
        cpu_cores: null,
        ram_mb: null,
        bandwidth_mb: null,
        network_type: null,
        next_due_date: null,
        original_price_cents: null,
        original_currency: null,
        original_term: null,
        initial_price_cents: null,
        initial_currency: null,
        owned_since: null,
      }),
    )
    expect(v).toMatchObject({
      plan: '',
      cpu_cores: '',
      ram: { value: '' },
      bandwidth: { value: '' },
      network_type: '',
      next_due_date: '',
      original: { amount: '', currency: '', term: '' },
      initial: { amount: '', currency: '' },
      owned_since: '',
    })
  })
})

describe('toRequest', () => {
  it('maps a create form to the API body, never with an initial price', () => {
    const v: ServerFormValues = {
      ...filled(),
      plan: 'VPS 4',
      cpu_cores: '4',
      ram: { value: '8', unit: 'GB' },
      disks: [
        { size: '160', unit: 'GB', media: 'nvme' },
        { size: '1.5', unit: 'TB', media: 'hdd' },
      ],
      bandwidth: { value: '', unit: 'TB' },
      port_speed_mbps: '1000',
      network_type: 'dual',
      next_due_date: '2027-01-15',
      auto_renew: true,
      original: { amount: '20', currency: 'EUR', term: 'monthly' },
      initial: { amount: '5.00', currency: 'EUR' },
      labels: [
        { id: 11, name: 'backup' },
        { id: 10, name: 'prod' },
      ],
      ips: ['203.0.113.4', '2001:db8::1'],
      notes: 'hi',
    }
    const r = toRequest(v, 'create')
    expect(r).toEqual({
      ok: true,
      body: {
        hostname: 'fra1.example.net',
        plan: 'VPS 4',
        provider_id: 1,
        location_id: 2,
        os_id: 3,
        virt: 'kvm',
        cpu_cores: 4,
        cpu_model: '',
        ram_mb: 8 * GB,
        disks: [
          { size_mb: 160 * GB, media: 'nvme' },
          { size_mb: 1536 * GB, media: 'hdd' },
        ],
        bandwidth_mb: null,
        port_speed_mbps: 1000,
        network_type: 'dual',
        price_cents: 1250,
        currency: 'EUR',
        term: 'monthly',
        next_due_date: '2027-01-15',
        auto_renew: true,
        original_price_cents: 2000,
        original_currency: 'EUR',
        original_term: 'monthly',
        promo: false,
        flash: false,
        keep: true,
        active: true,
        transferrable: false,
        show_public: false,
        owned_since: null,
        labels: [11, 10],
        ips: ['203.0.113.4', '2001:db8::1'],
        notes: 'hi',
      },
    })
    if (r.ok) expect(Object.keys(r.body).filter((k) => k.startsWith('initial'))).toEqual([])
  })

  it('sends the initial price on update, or nulls when it is empty', () => {
    const set = toRequest({ ...filled(), initial: { amount: '9.99', currency: 'EUR' } }, 'update')
    expect(set.ok && [set.body.initial_price_cents, set.body.initial_currency]).toEqual([999, 'EUR'])
    const empty = toRequest(filled(), 'update')
    expect(empty.ok && [empty.body.initial_price_cents, empty.body.initial_currency]).toEqual([null, null])
  })

  it('sends auto_renew false for one_time and nulls for an empty original price', () => {
    const price = { amount: '30', currency: 'USD', term: 'one_time' } as const
    const r = toRequest({ ...filled(), price, auto_renew: true }, 'create')
    expect(r.ok && r.body).toMatchObject({
      term: 'one_time',
      auto_renew: false,
      original_price_cents: null,
      original_currency: null,
      original_term: null,
    })
  })

  it('reports every missing required field at once, in words', () => {
    const empty = { ...defaultValues(), price: { amount: '', currency: '', term: '' } as const }
    const r = toRequest({ ...empty, disks: [{ size: '', unit: 'GB', media: 'ssd' }] }, 'create')
    expect(r).toEqual({
      ok: false,
      errors: {
        hostname: E.required.hostname,
        provider: E.required.provider,
        location: E.required.location,
        os: E.required.os,
        'price.amount': strings.price.amountErrors.required,
        'price.currency': E.required.currency,
        'price.term': E.required.term,
        'disks.0.size': E.required.diskSize,
      },
    })
    expect(toRequest({ ...filled(), hostname: '   ' }, 'create')).toEqual({
      ok: false,
      errors: { hostname: E.required.hostname },
    })
  })

  it('keeps Promo on whenever Flash is on', () => {
    const r = toRequest({ ...filled(), flash: true, promo: false }, 'create')
    expect(r.ok && [r.body.flash, r.body.promo]).toEqual([true, true])
  })

  it('reports every input it cannot encode, under its form path', () => {
    const r = toRequest(
      {
        ...filled(),
        price: { amount: '12,50', currency: 'EUR', term: 'monthly' },
        original: { amount: '-1', currency: 'EUR', term: 'monthly' },
        initial: { amount: 'x', currency: 'EUR' },
        cpu_cores: '0',
        port_speed_mbps: '1000001',
        ram: { value: '0.5', unit: 'MB' },
        bandwidth: { value: '0', unit: 'GB' },
        disks: [
          { size: '1', unit: 'GB', media: 'ssd' },
          { size: 'big', unit: 'GB', media: 'ssd' },
        ],
      },
      'update',
    )
    expect(r).toEqual({
      ok: false,
      errors: {
        'price.amount': strings.price.amountErrors.format,
        'original.amount': strings.price.amountErrors.negative,
        'initial.amount': strings.price.amountErrors.format,
        cpu_cores: E.count(4096),
        port_speed_mbps: E.count(1_000_000),
        ram: E.size,
        bandwidth: E.sizeRange,
        'disks.1.size': E.size,
      },
    })
  })

  it('adds an IP typed but not yet added, in canonical form', () => {
    const r = toRequest({ ...filled(), ips: ['203.0.113.4'], ip_text: ' 2001:DB8:0::1 ' }, 'create')
    expect(r.ok && r.body.ips).toEqual(['203.0.113.4', '2001:db8::1'])
    const blank = toRequest({ ...filled(), ips: ['203.0.113.4'], ip_text: '  ' }, 'create')
    expect(blank.ok && blank.body.ips).toEqual(['203.0.113.4'])
  })

  it('refuses a typed IP that is malformed or already listed, under the IP input', () => {
    expect(toRequest({ ...filled(), ip_text: '10.0.0.1/24' }, 'create')).toEqual({
      ok: false,
      errors: { ip_text: E.ip },
    })
    expect(toRequest({ ...filled(), ips: ['2001:db8::1'], ip_text: '2001:db8:0::1' }, 'create')).toEqual({
      ok: false,
      errors: { ip_text: E.ipDuplicate },
    })
  })

  it('ignores the initial amount on create even when it is invalid', () => {
    expect(toRequest({ ...filled(), initial: { amount: 'x', currency: 'EUR' } }, 'create').ok).toBe(true)
  })

  it('round-trips a response through the form to an equivalent update body', () => {
    const r = toRequest(toForm(Server.parse(response)), 'update')
    expect(r.ok && r.body).toMatchObject({
      ram_mb: response.ram_mb,
      disks: response.disks,
      bandwidth_mb: response.bandwidth_mb,
      price_cents: 1250,
      original_price_cents: 2000,
      initial_price_cents: 999,
      labels: [11, 10],
      ips: response.ips,
    })
  })
})

describe('clearErrors', () => {
  it('drops the errors of the changed fields and of their parts, and keeps the rest', () => {
    const errors = {
      hostname: 'required',
      'price.amount': 'x',
      'price.currency': 'y',
      priceless: 'z',
      ips: 'too many',
      'ips.3': 'duplicate',
      ip_text: 'bad',
    }
    expect(clearErrors(errors, ['price', 'ips'])).toEqual({ hostname: 'required', priceless: 'z', ip_text: 'bad' })
    expect(clearErrors(errors, ['plan'])).toBe(errors)
  })
})

describe('formErrors', () => {
  it('maps 422 field keys to form paths and the core\'s messages to words', () => {
    expect(
      formErrors({
        hostname: 'required',
        provider_id: 'unknown provider',
        location_id: 'required',
        os_id: 'required',
        price_cents: 'must not be negative',
        currency: 'required',
        term: 'unknown term',
        original_price_cents: 'is too large',
        original_currency: 'must be a 3-letter upper-case currency code',
        original_term: 'required with the other parts of this price',
        initial_price_cents: 'set from the price on create',
        initial_currency: 'something new',
        ram_mb: 'must be between 1 and 1099511627776',
        bandwidth_mb: 'required',
        'disks.2.size_mb': 'required',
        'disks.2.media': 'unknown media',
        'ips.3': 'duplicate',
        labels: 'unknown label',
        notes: 'must be at most 10000 characters',
      }),
    ).toEqual({
      hostname: E.required.hostname,
      provider: E.core['unknown provider'],
      location: E.required.location,
      os: E.required.os,
      'price.amount': strings.price.amountErrors.negative,
      'price.currency': E.required.currency,
      'price.term': E.core['unknown term'],
      'original.amount': strings.price.amountErrors.tooLarge,
      'original.currency': E.core['must be a 3-letter upper-case currency code'],
      'original.term': E.core['required with the other parts of this price'],
      'initial.amount': E.core['set from the price on create'],
      'initial.currency': 'something new',
      ram: E.count(1099511627776),
      bandwidth: E.required.other,
      'disks.2.size': E.required.diskSize,
      'disks.2.media': E.core['unknown media'],
      'ips.3': E.ipDuplicate,
      labels: E.core['unknown label'],
      notes: E.core['must be at most 10000 characters'],
    })
  })
})
