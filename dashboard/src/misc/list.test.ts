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
import type { Misc } from './schemas'

let nextId = 1

const ref = (name: string) => ({ id: nextId++, name })

/** A misc service with every optional field empty; `over` sets what a test needs. */
function misc(over: Partial<Misc> = {}): Misc {
  return {
    id: nextId++,
    name: 'Service',
    provider: ref('Provider'),
    price_cents: 1000,
    currency: 'USD',
    term: 'monthly',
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

/** Names of `rows` sorted by `column` in `dir`. */
function sorted(rows: Misc[], column: SortableColumnId, dir: 'asc' | 'desc') {
  return [...rows].sort(compare(column, dir)).map((m) => m.name)
}

const discount = (off_percent: number) => ({ ratio_bp: 10000 - off_percent * 100, off_percent, savings_cents: 100, savings: 'yearly' as const })

describe('columns', () => {
  it('lists every column once, in the fixed order, with its default width', () => {
    expect(COLUMNS.map((c) => [c.id, c.width])).toEqual([
      ['name', 240], ['provider', 140], ['price', 150], ['next_due', 120], ['labels', 160], ['flags', 150],
      ['ips', 180], ['yearly', 120], ['discount', 100], ['owned_since', 120],
    ])
  })

  it('labels the name column "Name" and the due date "Next due"', () => {
    const label = Object.fromEntries(COLUMNS.map((c) => [c.id, c.label]))
    expect(label.name).toBe('Name')
    expect(label.provider).toBe('Provider')
    expect(label.next_due).toBe('Next due')
  })

  it('shows Name, Provider, Price, Next due, Labels and flags by default', () => {
    expect(DEFAULT_VISIBLE).toEqual(['name', 'provider', 'price', 'next_due', 'labels', 'flags'])
  })

  it('sorts scalar columns only: not Labels, flags or IPs', () => {
    expect(COLUMNS.filter((c) => !isSortable(c.id)).map((c) => c.id)).toEqual(['labels', 'flags', 'ips'])
  })

  it('has a label and a default width of at least 48 px for each column', () => {
    for (const c of COLUMNS) {
      expect(c.label).not.toBe('')
      expect(c.width).toBeGreaterThanOrEqual(48)
    }
  })
})

describe('matches', () => {
  const m = misc({
    name: 'Object Storage',
    provider: ref('Backblaze'),
    labels: [ref('backup'), ref('Media')],
    ips: ['198.51.100.7', '2001:db8::42'],
    notes: 'renewal needle',
  })

  it.each([
    ['the name', 'OBJECT st'],
    ['the provider', 'blaze'],
    ['a label', 'media'],
    ['an IPv4 address', '100.7'],
    ['an IPv6 address', '2001:DB8::42'],
  ])('finds %s, case-insensitively', (_field, q) => {
    expect(matches(m, q)).toBe(true)
  })

  it('matches everything for an empty or blank query', () => {
    expect(matches(m, '')).toBe(true)
    expect(matches(m, '   ')).toBe(true)
  })

  it('does not match the notes or a near miss', () => {
    expect(matches(m, 'needle')).toBe(false)
    expect(matches(m, 'object storage pro')).toBe(false)
  })

  it('does not match "None" or "null" for a service without a provider', () => {
    const bare = misc({ name: 'VPN', provider: null })
    expect(matches(bare, 'none')).toBe(false)
    expect(matches(bare, 'None')).toBe(false)
    expect(matches(bare, 'null')).toBe(false)
    expect(matches(bare, 'vpn')).toBe(true)
  })

  it('matches "None" without a provider only where another field holds it', () => {
    expect(matches(misc({ name: 'Nonesuch mail', provider: null }), 'none')).toBe(true)
    expect(matches(misc({ name: 'VPN', provider: null, labels: [ref('none-tier')] }), 'None')).toBe(true)
  })
})

describe('compare', () => {
  it('sorts names case-insensitively, with numbers in numeric order', () => {
    const list = [misc({ name: 'vpn10' }), misc({ name: 'Vpn2' }), misc({ name: 'alpha' })]
    expect(sorted(list, 'name', 'asc')).toEqual(['alpha', 'Vpn2', 'vpn10'])
    expect(sorted(list, 'name', 'desc')).toEqual(['vpn10', 'Vpn2', 'alpha'])
  })

  it('sorts the provider by its name, a service without one last both ways', () => {
    const list = [
      misc({ name: 'a', provider: null }),
      misc({ name: 'b', provider: ref('Wasabi') }),
      misc({ name: 'c', provider: ref('backblaze') }),
    ]
    expect(sorted(list, 'provider', 'asc')).toEqual(['c', 'b', 'a'])
    expect(sorted(list, 'provider', 'desc')).toEqual(['b', 'c', 'a'])
  })

  it('sorts price by the monthly amount, one_time and not converted last both ways', () => {
    const list = [
      misc({ name: 'once', term: 'one_time', monthly_cents: null }),
      misc({ name: 'cheap', monthly_cents: 80 }),
      misc({ name: 'unconverted', currency: 'CHF', monthly_cents: null }),
      misc({ name: 'dear', monthly_cents: 1500 }),
    ]
    expect(sorted(list, 'price', 'asc')).toEqual(['cheap', 'dear', 'once', 'unconverted'])
    expect(sorted(list, 'price', 'desc')).toEqual(['dear', 'cheap', 'once', 'unconverted'])
  })

  it.each<[SortableColumnId, Partial<Misc>, Partial<Misc>]>([
    ['next_due', { next_due_date: '2026-12-31' }, { next_due_date: '2027-01-02' }],
    ['yearly', { yearly_cents: 900 }, { yearly_cents: 12000 }],
    ['discount', { discount: discount(5) }, { discount: discount(40) }],
    ['owned_since', { owned_since: '2019-03-01' }, { owned_since: '2024-11-30' }],
  ])('sorts %s by value, empty last both ways', (column, low, high) => {
    const list = [misc({ name: 'none' }), misc({ name: 'high', ...high }), misc({ name: 'low', ...low })]
    expect(sorted(list, column, 'asc')).toEqual(['low', 'high', 'none'])
    expect(sorted(list, column, 'desc')).toEqual(['high', 'low', 'none'])
  })

  it('sorts the yearly amount by value, not as text', () => {
    const list = [misc({ name: 'a', yearly_cents: 10000 }), misc({ name: 'b', yearly_cents: 999 })]
    expect(sorted(list, 'yearly', 'asc')).toEqual(['b', 'a'])
  })

  it('breaks ties by name, then id, ascending whatever the direction', () => {
    const p = ref('Same')
    const first = misc({ name: 'twin', provider: p })
    const second = misc({ name: 'twin', provider: p })
    const list = [second, misc({ name: 'b', provider: p }), first, misc({ name: 'A', provider: p })]
    for (const dir of ['asc', 'desc'] as const) {
      const ids = [...list].sort(compare('provider', dir)).map((m) => m.id)
      expect(ids).toEqual([list[3].id, list[1].id, first.id, second.id])
    }
  })

  it('breaks ties among services without a provider by name, then id', () => {
    const first = misc({ name: 'twin', provider: null })
    const second = misc({ name: 'twin', provider: null })
    const list = [second, misc({ name: 'Z', provider: ref('Any') }), first, misc({ name: 'a', provider: null })]
    for (const dir of ['asc', 'desc'] as const) {
      const ids = [...list].sort(compare('provider', dir)).map((m) => m.id)
      expect(ids).toEqual([list[1].id, list[3].id, first.id, second.id])
    }
  })
})

describe('tabCounts', () => {
  const list = [
    misc({ name: 'mail relay', active: true }),
    misc({ name: 'old mail', active: false }),
    misc({ name: 'cdn', active: true, provider: ref('Bunny') }),
    misc({ name: 'vpn', active: false, provider: null }),
    misc({ name: 'dns', active: false }),
  ]

  it('counts every row per tab without a search', () => {
    expect(tabCounts(list, '')).toEqual({ all: 5, active: 2, inactive: 3 })
  })

  it('counts only the rows each tab would show for the search', () => {
    expect(tabCounts(list, 'MAIL')).toEqual({ all: 2, active: 1, inactive: 1 })
    expect(tabCounts(list, 'bunny')).toEqual({ all: 1, active: 1, inactive: 0 })
    expect(tabCounts(list, 'none')).toEqual({ all: 0, active: 0, inactive: 0 })
  })
})

describe('ListSearch', () => {
  const defaults = { status: 'active', q: '', sort: undefined, dir: 'asc' }

  it('fills in the defaults for an empty search', () => {
    expect(ListSearch.parse({})).toEqual(defaults)
  })

  it('keeps valid values, including the provider and next_due columns', () => {
    expect(ListSearch.parse({ status: 'all', q: 'cdn', sort: 'provider', dir: 'desc' })).toEqual({
      status: 'all',
      q: 'cdn',
      sort: 'provider',
      dir: 'desc',
    })
    expect(ListSearch.parse({ sort: 'next_due' }).sort).toBe('next_due')
  })

  it('turns garbage into the defaults, field by field', () => {
    expect(ListSearch.parse({ status: 'x', q: { a: 1 }, sort: 'nope', dir: 'up' })).toEqual(defaults)
    expect(ListSearch.parse({ sort: 'hostname' })).toEqual(defaults)
    expect(ListSearch.parse({ sort: 'expires' })).toEqual(defaults)
    expect(ListSearch.parse({ sort: 'registrar' })).toEqual(defaults)
    expect(ListSearch.parse({ status: 'inactive', sort: 'suffix' })).toEqual({ ...defaults, status: 'inactive' })
  })

  it('drops the direction when there is no valid sort column', () => {
    expect(ListSearch.parse({ dir: 'desc' })).toEqual(defaults)
    for (const sort of ['labels', 'flags', 'ips']) {
      expect(ListSearch.parse({ status: 'all', sort, dir: 'desc' })).toEqual({ ...defaults, status: 'all' })
    }
    expect(ListSearch.parse({ sort: 'price', dir: 'desc' })).toEqual({ ...defaults, sort: 'price', dir: 'desc' })
  })

  it('reads a numeric or boolean query as text', () => {
    expect(ListSearch.parse({ q: 198 }).q).toBe('198')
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

  it('lives under its own key, apart from the servers and domains lists', () => {
    expect(LIST_PREFS_KEY).toBe('hostledger:misc-list')
  })

  it('defaults to the default columns and widths, and nothing else', () => {
    expect(DEFAULT_LIST_PREFS).toEqual(defaults)
  })

  it.each<[string, unknown, unknown]>([
    ['absent', undefined, defaults],
    ['a number', 42, defaults],
    ['an array', [], defaults],
    ['valid', { visible: ['name', 'ips'], widths: { name: 300 } }, { visible: ['name', 'ips'], widths: { name: 300 } }],
    ['without the name column', { visible: ['ips', 'provider', 'ips'], widths: {} }, { visible: ['name', 'provider', 'ips'], widths: {} }],
    ['unknown columns and widths', { visible: ['suffix', 'yearly'], widths: { suffix: 99, yearly: 1e9, ips: '9' } }, { visible: ['name', 'yearly'], widths: { yearly: 960 } }],
    ['a servers-only field', { visible: ['name'], widths: {}, shortHostnames: true }, { visible: ['name'], widths: {} }],
  ])('parses %s', (_case, value, expected) => {
    expect(parseListPrefs(value)).toEqual(expected)
  })

  it('loads garbage from storage as the defaults, and keeps the name column on', async () => {
    vi.stubGlobal('window', { localStorage: memoryStorage('{not json') })
    await useListPrefs.persist.rehydrate()
    expect(useListPrefs.getState()).toMatchObject(defaults)

    vi.stubGlobal('window', { localStorage: memoryStorage(stored({ visible: ['ips'], widths: { name: 12 } })) })
    await useListPrefs.persist.rehydrate()
    expect(useListPrefs.getState()).toMatchObject({ visible: ['name', 'ips'], widths: { name: 48 } })
    useListPrefs.getState().setVisible('name', false)
    expect(useListPrefs.getState().visible).toEqual(['name', 'ips'])
  })

  it('writes {visible, widths} under its key and resets both', async () => {
    const storage = memoryStorage(null)
    vi.stubGlobal('window', { localStorage: storage })
    await useListPrefs.persist.rehydrate()
    useListPrefs.getState().setVisible('ips', true)
    useListPrefs.getState().setWidth('ips', 250)
    expect(JSON.parse(storage.data.get(LIST_PREFS_KEY) ?? 'null').state).toEqual({
      visible: [...DEFAULT_VISIBLE, 'ips'],
      widths: { ips: 250 },
    })
    expect(storage.data.has('hostledger:servers-list')).toBe(false)
    expect(storage.data.has('hostledger:domains-list')).toBe(false)
    useListPrefs.getState().resetColumns()
    expect(useListPrefs.getState()).toMatchObject(defaults)
  })
})
