import { describe, expect, it } from 'vitest'
import {
  COLUMNS,
  DEFAULT_VISIBLE,
  ListSearch,
  compare,
  isSortable,
  matches,
  shortHostname,
  tabCounts,
  type SortableColumnId,
} from './list'
import type { Server } from './schemas'

let nextId = 1

/** A server with every optional field empty; `over` sets what a test needs. */
function server(over: Partial<Server> = {}): Server {
  return {
    id: nextId++,
    hostname: 'host',
    plan: null,
    provider: null,
    location: null,
    os: null,
    virt: 'kvm',
    cpu_cores: null,
    cpu_model: null,
    ram_mb: null,
    disks: [],
    bandwidth_mb: null,
    port_speed_mbps: null,
    network_type: null,
    price_cents: 500,
    currency: 'USD',
    term: 'monthly',
    next_due_date: null,
    auto_renew: false,
    original_price_cents: null,
    original_currency: null,
    original_term: null,
    initial_price_cents: null,
    initial_currency: null,
    promo: false,
    flash: false,
    keep: true,
    active: true,
    transferrable: false,
    owned_since: null,
    show_public: false,
    labels: [],
    ips: [],
    notes: '',
    created_at: 0,
    updated_at: 0,
    display_currency: 'USD',
    monthly_cents: null,
    yearly_cents: null,
    discount: null,
    initial_change_bp: null,
    ...over,
  }
}

const ref = (name: string) => ({ id: nextId++, name })

/** Hostnames of `servers` sorted by `column` in `dir`. */
function sorted(servers: Server[], column: SortableColumnId, dir: 'asc' | 'desc') {
  return [...servers].sort(compare(column, dir)).map((s) => s.hostname)
}

describe('columns', () => {
  it('lists every column once, in the fixed order', () => {
    expect(COLUMNS.map((c) => c.id)).toEqual([
      'hostname', 'provider', 'location', 'price', 'next_due', 'labels', 'flags',
      'plan', 'os', 'virt', 'cpu', 'ram', 'disk', 'bandwidth', 'port', 'network', 'ips', 'yearly', 'discount',
      'initial_price', 'owned_since', 'transferrable',
    ])
  })

  it('shows Hostname, Provider, Location, Price, Next due, Labels and flags by default', () => {
    expect(DEFAULT_VISIBLE).toEqual(['hostname', 'provider', 'location', 'price', 'next_due', 'labels', 'flags'])
  })

  it('sorts scalar columns only: not Labels, IPs, flags or Transferrable', () => {
    expect(COLUMNS.filter((c) => !isSortable(c.id)).map((c) => c.id)).toEqual(['labels', 'flags', 'ips', 'transferrable'])
  })

  it('has a label and a default width of at least 48 px for each column', () => {
    for (const c of COLUMNS) {
      expect(c.label).not.toBe('')
      expect(c.width).toBeGreaterThanOrEqual(48)
    }
  })
})

describe('shortHostname', () => {
  it.each([
    ['web1.example.com', 'web1'],
    ['web1', 'web1'],
    ['web1.', 'web1'],
    ['web1.example.com.', 'web1'],
    ['203.0.113.4', '203.0.113.4'],
    ['2001:db8::1', '2001:db8::1'],
    ['::ffff:192.0.2.1', '::ffff:192.0.2.1'],
    ['.hidden', '.hidden'],
  ])('%s → %s', (hostname, short) => {
    expect(shortHostname(hostname)).toBe(short)
  })
})

describe('matches', () => {
  const s = server({
    hostname: 'fra1.example.net',
    plan: 'CX22',
    provider: ref('Hetzner'),
    location: ref('Falkenstein'),
    os: ref('Debian 13'),
    labels: [ref('production'), ref('Backup')],
    ips: ['203.0.113.4', '2001:db8::1'],
  })

  it.each([
    ['hostname', 'FRA1'],
    ['plan', 'cx2'],
    ['provider', 'hetz'],
    ['location', 'STEIN'],
    ['OS', 'debian'],
    ['a label', 'backup'],
    ['an IPv4 address', '113.4'],
    ['an IPv6 address', '2001:DB8::1'],
  ])('finds %s, case-insensitively', (_field, q) => {
    expect(matches(s, q)).toBe(true)
  })

  it('matches everything for an empty or blank query', () => {
    expect(matches(s, '')).toBe(true)
    expect(matches(s, '   ')).toBe(true)
    expect(matches(server(), '')).toBe(true)
  })

  it('does not match other fields, a missing value or a near miss', () => {
    expect(matches(server({ notes: 'needle', cpu_model: 'needle' }), 'needle')).toBe(false)
    expect(matches(server({ plan: null }), 'null')).toBe(false)
    expect(matches(s, 'fra2')).toBe(false)
  })
})

describe('compare', () => {
  it('sorts text case-insensitively, with numbers in names in numeric order', () => {
    const list = [server({ hostname: 'web10' }), server({ hostname: 'Web2' }), server({ hostname: 'alpha' })]
    expect(sorted(list, 'hostname', 'asc')).toEqual(['alpha', 'Web2', 'web10'])
    expect(sorted(list, 'hostname', 'desc')).toEqual(['web10', 'Web2', 'alpha'])
  })

  it('sorts numbers by value, not as text', () => {
    const list = [server({ hostname: 'a', ram_mb: 2048 }), server({ hostname: 'b', ram_mb: 512 })]
    expect(sorted(list, 'ram', 'asc')).toEqual(['b', 'a'])
  })

  it('sorts dates, and the disk column by total size', () => {
    const dated = [server({ hostname: 'a', next_due_date: '2027-01-02' }), server({ hostname: 'b', next_due_date: '2026-12-31' })]
    expect(sorted(dated, 'next_due', 'asc')).toEqual(['b', 'a'])
    const disks = [
      server({ hostname: 'one', disks: [{ size_mb: 3000, media: 'ssd' }] }),
      server({ hostname: 'two', disks: [{ size_mb: 2000, media: 'ssd' }, { size_mb: 2000, media: 'hdd' }] }),
    ]
    expect(sorted(disks, 'disk', 'asc')).toEqual(['one', 'two'])
  })

  it('puts empty values last in both directions', () => {
    const list = [server({ hostname: 'none', provider: null }), server({ hostname: 'b', provider: ref('B') }), server({ hostname: 'a', provider: ref('A') })]
    expect(sorted(list, 'provider', 'asc')).toEqual(['a', 'b', 'none'])
    expect(sorted(list, 'provider', 'desc')).toEqual(['b', 'a', 'none'])
  })

  it('sorts price by the monthly amount, one_time and not converted last both ways', () => {
    const list = [
      server({ hostname: 'once', term: 'one_time', monthly_cents: null }),
      server({ hostname: 'cheap', monthly_cents: 400 }),
      server({ hostname: 'unconverted', currency: 'CHF', monthly_cents: null }),
      server({ hostname: 'dear', price_cents: 100, term: 'monthly', monthly_cents: 4000 }),
    ]
    expect(sorted(list, 'price', 'asc')).toEqual(['cheap', 'dear', 'once', 'unconverted'])
    expect(sorted(list, 'price', 'desc')).toEqual(['dear', 'cheap', 'once', 'unconverted'])
  })

  it('treats unlimited bandwidth as the most', () => {
    const list = [server({ hostname: 'unlimited', bandwidth_mb: null }), server({ hostname: 'capped', bandwidth_mb: 1024 })]
    expect(sorted(list, 'bandwidth', 'asc')).toEqual(['capped', 'unlimited'])
    expect(sorted(list, 'bandwidth', 'desc')).toEqual(['unlimited', 'capped'])
  })

  it('groups the initial price by currency, then by amount', () => {
    const list = [
      server({ hostname: 'usd-big', initial_price_cents: 1200, initial_currency: 'USD' }),
      server({ hostname: 'usd-small', initial_price_cents: 500, initial_currency: 'USD' }),
      server({ hostname: 'eur', initial_price_cents: 9999, initial_currency: 'EUR' }),
    ]
    expect(sorted(list, 'initial_price', 'asc')).toEqual(['eur', 'usd-small', 'usd-big'])
  })

  it('breaks ties by hostname, then id, ascending whatever the direction', () => {
    const p = ref('Same')
    const first = server({ hostname: 'twin', provider: p })
    const second = server({ hostname: 'twin', provider: p })
    const list = [second, server({ hostname: 'b', provider: p }), first, server({ hostname: 'A', provider: p })]
    for (const dir of ['asc', 'desc'] as const) {
      const ids = [...list].sort(compare('provider', dir)).map((s) => s.id)
      expect(ids).toEqual([list[3].id, list[1].id, first.id, second.id])
    }
  })
})

describe('tabCounts', () => {
  const list = [
    server({ hostname: 'web1', active: true }),
    server({ hostname: 'web2', active: false }),
    server({ hostname: 'db1', active: true }),
    server({ hostname: 'db2', active: false }),
    server({ hostname: 'db3', active: false }),
  ]

  it('counts every row per tab without a search', () => {
    expect(tabCounts(list, '')).toEqual({ all: 5, active: 2, inactive: 3 })
  })

  it('counts only the rows each tab would show for the search', () => {
    expect(tabCounts(list, 'DB')).toEqual({ all: 3, active: 1, inactive: 2 })
    expect(tabCounts(list, 'nothing')).toEqual({ all: 0, active: 0, inactive: 0 })
  })
})

describe('ListSearch', () => {
  const defaults = { status: 'active', q: '', sort: undefined, dir: 'asc' }

  it('fills in the defaults for an empty search', () => {
    expect(ListSearch.parse({})).toEqual(defaults)
  })

  it('keeps valid values', () => {
    expect(ListSearch.parse({ status: 'all', q: 'fra', sort: 'price', dir: 'desc' })).toEqual({
      status: 'all',
      q: 'fra',
      sort: 'price',
      dir: 'desc',
    })
  })

  it('turns garbage into the defaults, field by field', () => {
    expect(ListSearch.parse({ status: 'x', q: { a: 1 }, sort: 'nope', dir: 'up' })).toEqual(defaults)
    expect(ListSearch.parse({ status: 'inactive', sort: 'labels' })).toEqual({ ...defaults, status: 'inactive' })
    expect(ListSearch.parse({ sort: 'flags', dir: 1 })).toEqual(defaults)
  })

  it('drops the direction when there is no valid sort column', () => {
    expect(ListSearch.parse({ dir: 'desc' })).toEqual(defaults)
    expect(ListSearch.parse({ status: 'all', sort: 'labels', dir: 'desc' })).toEqual({ ...defaults, status: 'all' })
    expect(ListSearch.parse({ sort: 'price', dir: 'desc' })).toEqual({ ...defaults, sort: 'price', dir: 'desc' })
  })

  it('reads a numeric or boolean query (the router parses `?q=203` and `?q=true` as such) as text', () => {
    expect(ListSearch.parse({ q: 203 }).q).toBe('203')
    expect(ListSearch.parse({ q: true }).q).toBe('true')
  })
})
