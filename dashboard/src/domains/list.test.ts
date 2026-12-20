import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  COLUMNS,
  DEFAULT_LIST_PREFS,
  DEFAULT_VISIBLE,
  LIST_PREFS_KEY,
  ListSearch,
  compare,
  isSortable,
  matches,
  parseListPrefs,
  tabCounts,
  useListPrefs,
  type SortableColumnId,
} from './list'
import type { Domain } from './schemas'

let nextId = 1

const ref = (name: string) => ({ id: nextId++, name })

/** A domain with every optional field empty; `over` sets what a test needs. */
function domain(over: Partial<Domain> = {}): Domain {
  return {
    id: nextId++,
    name: 'example.com',
    suffix: 'com',
    registrar: ref('Registrar'),
    ns1: null,
    ns2: null,
    ns3: null,
    price_cents: 1000,
    currency: 'USD',
    term: 'annual',
    next_due_date: null,
    auto_renew: false,
    original_price_cents: null,
    original_currency: null,
    original_term: null,
    active: true,
    owned_since: null,
    labels: [],
    ips: [],
    notes: '',
    created_at: 0,
    updated_at: 0,
    display_currency: 'USD',
    monthly_cents: null,
    yearly_cents: null,
    discount: null,
    ...over,
  }
}

/** Names of `domains` sorted by `column` in `dir`. */
function sorted(domains: Domain[], column: SortableColumnId, dir: 'asc' | 'desc') {
  return [...domains].sort(compare(column, dir)).map((d) => d.name)
}

const discount = (off_percent: number) => ({ ratio_bp: 10000 - off_percent * 100, off_percent, savings_cents: 100, savings: 'yearly' as const })

describe('columns', () => {
  it('lists every column once, in the fixed order, with its default width', () => {
    expect(COLUMNS.map((c) => [c.id, c.width])).toEqual([
      ['name', 260], ['registrar', 140], ['price', 150], ['expires', 120], ['labels', 160], ['flags', 150],
      ['suffix', 100], ['nameservers', 220], ['ips', 180], ['yearly', 120], ['discount', 100], ['owned_since', 120],
    ])
  })

  it('labels the name column "Domain" and the due date "Expires"', () => {
    const label = Object.fromEntries(COLUMNS.map((c) => [c.id, c.label]))
    expect(label.name).toBe('Domain')
    expect(label.expires).toBe('Expires')
  })

  it('shows Domain, Registrar, Price, Expires, Labels and flags by default', () => {
    expect(DEFAULT_VISIBLE).toEqual(['name', 'registrar', 'price', 'expires', 'labels', 'flags'])
  })

  it('sorts scalar columns only: not Labels, flags, Nameservers or IPs', () => {
    expect(COLUMNS.filter((c) => !isSortable(c.id)).map((c) => c.id)).toEqual(['labels', 'flags', 'nameservers', 'ips'])
  })

  it('has a label and a default width of at least 48 px for each column', () => {
    for (const c of COLUMNS) {
      expect(c.label).not.toBe('')
      expect(c.width).toBeGreaterThanOrEqual(48)
    }
  })
})

describe('matches', () => {
  const d = domain({
    name: 'shop.example.net',
    registrar: ref('Porkbun'),
    ns1: 'ns1.dnshost.org',
    ns2: 'ns2.dnshost.org',
    ns3: 'backup-ns.other.io',
    labels: [ref('production'), ref('Mail')],
    ips: ['203.0.113.4', '2001:db8::1'],
    notes: 'renewal needle',
  })

  it.each([
    ['the name', 'SHOP.ex'],
    ['the registrar', 'pork'],
    ['NS1', 'NS1.DNS'],
    ['NS2', 'ns2.dns'],
    ['NS3', 'backup-ns'],
    ['a label', 'mail'],
    ['an IPv4 address', '113.4'],
    ['an IPv6 address', '2001:DB8::1'],
  ])('finds %s, case-insensitively', (_field, q) => {
    expect(matches(d, q)).toBe(true)
  })

  it('matches everything for an empty or blank query', () => {
    expect(matches(d, '')).toBe(true)
    expect(matches(d, '   ')).toBe(true)
  })

  it('does not match the notes, a missing nameserver or a near miss', () => {
    expect(matches(d, 'needle')).toBe(false)
    expect(matches(domain({ ns1: null }), 'null')).toBe(false)
    expect(matches(d, 'shop.example.com')).toBe(false)
  })
})

describe('compare', () => {
  it('sorts names case-insensitively, with numbers in numeric order', () => {
    const list = [domain({ name: 'web10.dev' }), domain({ name: 'Web2.dev' }), domain({ name: 'alpha.dev' })]
    expect(sorted(list, 'name', 'asc')).toEqual(['alpha.dev', 'Web2.dev', 'web10.dev'])
    expect(sorted(list, 'name', 'desc')).toEqual(['web10.dev', 'Web2.dev', 'alpha.dev'])
  })

  it('sorts the registrar by its name', () => {
    const list = [domain({ name: 'a.com', registrar: ref('Namecheap') }), domain({ name: 'b.com', registrar: ref('cloudflare') })]
    expect(sorted(list, 'registrar', 'asc')).toEqual(['b.com', 'a.com'])
    expect(sorted(list, 'registrar', 'desc')).toEqual(['a.com', 'b.com'])
  })

  it('sorts the suffix by suffix, then by name in either direction', () => {
    const list = [
      domain({ name: 'zeta.com', suffix: 'com' }),
      domain({ name: 'shop.co.uk', suffix: 'co.uk' }),
      domain({ name: 'alpha.com', suffix: 'com' }),
      domain({ name: 'beta.dev', suffix: 'dev' }),
    ]
    expect(sorted(list, 'suffix', 'asc')).toEqual(['shop.co.uk', 'alpha.com', 'zeta.com', 'beta.dev'])
    expect(sorted(list, 'suffix', 'desc')).toEqual(['beta.dev', 'alpha.com', 'zeta.com', 'shop.co.uk'])
  })

  it('sorts price by the monthly amount, one_time and not converted last both ways', () => {
    const list = [
      domain({ name: 'once.com', term: 'one_time', monthly_cents: null }),
      domain({ name: 'cheap.com', monthly_cents: 80 }),
      domain({ name: 'unconverted.com', currency: 'CHF', monthly_cents: null }),
      domain({ name: 'dear.com', price_cents: 100, term: 'monthly', monthly_cents: 1500 }),
    ]
    expect(sorted(list, 'price', 'asc')).toEqual(['cheap.com', 'dear.com', 'once.com', 'unconverted.com'])
    expect(sorted(list, 'price', 'desc')).toEqual(['dear.com', 'cheap.com', 'once.com', 'unconverted.com'])
  })

  it.each<[SortableColumnId, Partial<Domain>, Partial<Domain>]>([
    ['expires', { next_due_date: '2026-12-31' }, { next_due_date: '2027-01-02' }],
    ['yearly', { yearly_cents: 900 }, { yearly_cents: 12000 }],
    ['discount', { discount: discount(5) }, { discount: discount(40) }],
    ['owned_since', { owned_since: '2019-03-01' }, { owned_since: '2024-11-30' }],
  ])('sorts %s by value, empty last both ways', (column, low, high) => {
    const list = [domain({ name: 'none.com' }), domain({ name: 'high.com', ...high }), domain({ name: 'low.com', ...low })]
    expect(sorted(list, column, 'asc')).toEqual(['low.com', 'high.com', 'none.com'])
    expect(sorted(list, column, 'desc')).toEqual(['high.com', 'low.com', 'none.com'])
  })

  it('sorts the yearly amount by value, not as text', () => {
    const list = [domain({ name: 'a.com', yearly_cents: 10000 }), domain({ name: 'b.com', yearly_cents: 999 })]
    expect(sorted(list, 'yearly', 'asc')).toEqual(['b.com', 'a.com'])
  })

  it('breaks ties by name, then id, ascending whatever the direction', () => {
    const r = ref('Same')
    const first = domain({ name: 'twin.com', registrar: r })
    const second = domain({ name: 'twin.com', registrar: r })
    const list = [second, domain({ name: 'b.com', registrar: r }), first, domain({ name: 'A.com', registrar: r })]
    for (const dir of ['asc', 'desc'] as const) {
      const ids = [...list].sort(compare('registrar', dir)).map((d) => d.id)
      expect(ids).toEqual([list[3].id, list[1].id, first.id, second.id])
    }
  })
})

describe('tabCounts', () => {
  const list = [
    domain({ name: 'shop.com', active: true }),
    domain({ name: 'old-shop.com', active: false }),
    domain({ name: 'blog.dev', active: true, registrar: ref('Gandi') }),
    domain({ name: 'mail.dev', active: false }),
    domain({ name: 'wiki.dev', active: false }),
  ]

  it('counts every row per tab without a search', () => {
    expect(tabCounts(list, '')).toEqual({ all: 5, active: 2, inactive: 3 })
  })

  it('counts only the rows each tab would show for the search', () => {
    expect(tabCounts(list, 'SHOP')).toEqual({ all: 2, active: 1, inactive: 1 })
    expect(tabCounts(list, 'gandi')).toEqual({ all: 1, active: 1, inactive: 0 })
    expect(tabCounts(list, 'nothing')).toEqual({ all: 0, active: 0, inactive: 0 })
  })
})

describe('ListSearch', () => {
  const defaults = { status: 'active', q: '', sort: undefined, dir: 'asc' }

  it('fills in the defaults for an empty search', () => {
    expect(ListSearch.parse({})).toEqual(defaults)
  })

  it('keeps valid values, including the suffix and expires columns', () => {
    expect(ListSearch.parse({ status: 'all', q: 'shop', sort: 'suffix', dir: 'desc' })).toEqual({
      status: 'all',
      q: 'shop',
      sort: 'suffix',
      dir: 'desc',
    })
    expect(ListSearch.parse({ sort: 'expires' }).sort).toBe('expires')
  })

  it('turns garbage into the defaults, field by field', () => {
    expect(ListSearch.parse({ status: 'x', q: { a: 1 }, sort: 'nope', dir: 'up' })).toEqual(defaults)
    expect(ListSearch.parse({ sort: 'hostname' })).toEqual(defaults)
    expect(ListSearch.parse({ sort: 'next_due' })).toEqual(defaults)
    expect(ListSearch.parse({ status: 'inactive', sort: 'nameservers' })).toEqual({ ...defaults, status: 'inactive' })
  })

  it('drops the direction when there is no valid sort column', () => {
    expect(ListSearch.parse({ dir: 'desc' })).toEqual(defaults)
    for (const sort of ['labels', 'flags', 'ips', 'nameservers']) {
      expect(ListSearch.parse({ status: 'all', sort, dir: 'desc' })).toEqual({ ...defaults, status: 'all' })
    }
    expect(ListSearch.parse({ sort: 'price', dir: 'desc' })).toEqual({ ...defaults, sort: 'price', dir: 'desc' })
  })

  it('reads a numeric or boolean query as text', () => {
    expect(ListSearch.parse({ q: 203 }).q).toBe('203')
    expect(ListSearch.parse({ q: true }).q).toBe('true')
  })
})

describe('list preferences', () => {
  function memoryStorage(initial: string | null) {
    const data = new Map<string, string>()
    if (initial !== null) data.set(LIST_PREFS_KEY, initial)
    return {
      data,
      getItem(k: string) { return data.get(k) ?? null },
      setItem(k: string, v: string) { data.set(k, v) },
      removeItem(k: string) { data.delete(k) },
    }
  }

  const stored = (state: unknown) => JSON.stringify({ state, version: 0 })
  const defaults = { visible: [...DEFAULT_VISIBLE], widths: {} }

  afterEach(() => vi.unstubAllGlobals())

  it('lives under its own key, apart from the servers list', () => {
    expect(LIST_PREFS_KEY).toBe('hostledger:domains-list')
  })

  it('defaults to the default columns and widths, and nothing else', () => {
    expect(DEFAULT_LIST_PREFS).toEqual(defaults)
  })

  it.each<[string, unknown, unknown]>([
    ['absent', undefined, defaults],
    ['a number', 42, defaults],
    ['an array', [], defaults],
    ['valid', { visible: ['name', 'suffix'], widths: { name: 300 } }, { visible: ['name', 'suffix'], widths: { name: 300 } }],
    ['without the name column', { visible: ['suffix', 'registrar', 'suffix'], widths: {} }, { visible: ['name', 'registrar', 'suffix'], widths: {} }],
    ['unknown columns and widths', { visible: ['hostname', 'ips'], widths: { hostname: 99, ips: 1e9, yearly: '9' } }, { visible: ['name', 'ips'], widths: { ips: 960 } }],
    ['a servers-only field', { visible: ['name'], widths: {}, shortHostnames: true }, { visible: ['name'], widths: {} }],
  ])('parses %s', (_case, value, expected) => {
    expect(parseListPrefs(value)).toEqual(expected)
  })

  it('loads garbage from storage as the defaults, and keeps the name column on', async () => {
    vi.stubGlobal('window', { localStorage: memoryStorage('{not json') })
    await useListPrefs.persist.rehydrate()
    expect(useListPrefs.getState()).toMatchObject(defaults)

    vi.stubGlobal('window', { localStorage: memoryStorage(stored({ visible: ['suffix'], widths: { name: 12 } })) })
    await useListPrefs.persist.rehydrate()
    expect(useListPrefs.getState()).toMatchObject({ visible: ['name', 'suffix'], widths: { name: 48 } })
    useListPrefs.getState().setVisible('name', false)
    expect(useListPrefs.getState().visible).toEqual(['name', 'suffix'])
  })

  it('writes {visible, widths} under its key and resets both', async () => {
    const storage = memoryStorage(null)
    vi.stubGlobal('window', { localStorage: storage })
    await useListPrefs.persist.rehydrate()
    useListPrefs.getState().setVisible('nameservers', true)
    useListPrefs.getState().setWidth('nameservers', 250)
    expect(JSON.parse(storage.data.get(LIST_PREFS_KEY) ?? 'null').state).toEqual({
      visible: [...DEFAULT_VISIBLE, 'nameservers'],
      widths: { nameservers: 250 },
    })
    expect(storage.data.has('hostledger:servers-list')).toBe(false)
    useListPrefs.getState().resetColumns()
    expect(useListPrefs.getState()).toMatchObject(defaults)
  })
})
