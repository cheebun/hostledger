import { describe, expect, it } from 'vitest'
import { createListLogic, fitWidths, inTab, MAX_WIDTH, MIN_WIDTH, STATUSES } from './list'

type Row = { id: number; name: string; vendor: string | null; cost: number | null; tags: string[]; active: boolean; notes: string }

let nextId = 1

function row(over: Partial<Row> = {}): Row {
  return { id: nextId++, name: 'item', vendor: null, cost: null, tags: [], active: true, notes: '', ...over }
}

const COLUMNS = [
  { id: 'name', label: 'Name', width: 200, defaultVisible: true },
  { id: 'vendor', label: 'Vendor', width: 120, defaultVisible: true },
  { id: 'tags', label: 'Tags', width: 150, defaultVisible: true },
  { id: 'cost', label: 'Cost', width: 100, defaultVisible: false },
] as const

const { COLUMN_IDS, DEFAULT_VISIBLE, isSortable, compare, matches, tabCounts, ListSearch } = createListLogic({
  columns: COLUMNS,
  sortKeys: {
    name(r: Row) { return r.name },
    vendor(r: Row) { return r.vendor },
    cost(r: Row) { return r.cost },
  },
  name(r) { return r.name },
  fields(r) { return [r.name, r.vendor, ...r.tags] },
})

function sorted(rows: Row[], column: 'name' | 'vendor' | 'cost', dir: 'asc' | 'desc') {
  return [...rows].sort(compare(column, dir)).map((r) => r.name)
}

describe('columns', () => {
  it('keeps the table order, the defaults and the sortable ones', () => {
    expect(COLUMN_IDS).toEqual(['name', 'vendor', 'tags', 'cost'])
    expect(DEFAULT_VISIBLE).toEqual(['name', 'vendor', 'tags'])
    expect(COLUMN_IDS.filter((id) => isSortable(id))).toEqual(['name', 'vendor', 'cost'])
  })

  it('resizes between 48 and 960 px', () => {
    expect([MIN_WIDTH, MAX_WIDTH]).toEqual([48, 960])
  })
})

describe('compare', () => {
  it('sorts text case-insensitively with numbers in numeric order, and numbers by value', () => {
    const list = [row({ name: 'web10', cost: 20 }), row({ name: 'Web2', cost: 3 }), row({ name: 'alpha', cost: 100 })]
    expect(sorted(list, 'name', 'asc')).toEqual(['alpha', 'Web2', 'web10'])
    expect(sorted(list, 'name', 'desc')).toEqual(['web10', 'Web2', 'alpha'])
    expect(sorted(list, 'cost', 'asc')).toEqual(['Web2', 'web10', 'alpha'])
  })

  it('puts empty values last in both directions', () => {
    const list = [row({ name: 'none' }), row({ name: 'b', vendor: 'B' }), row({ name: 'a', vendor: 'A' })]
    expect(sorted(list, 'vendor', 'asc')).toEqual(['a', 'b', 'none'])
    expect(sorted(list, 'vendor', 'desc')).toEqual(['b', 'a', 'none'])
  })

  it('breaks ties by name, then id, ascending whatever the direction', () => {
    const first = row({ name: 'twin', cost: 5 })
    const second = row({ name: 'twin', cost: 5 })
    const list = [second, row({ name: 'b', cost: 5 }), first, row({ name: 'A', cost: 5 })]
    for (const dir of ['asc', 'desc'] as const) {
      expect([...list].sort(compare('cost', dir)).map((r) => r.id)).toEqual([list[3].id, list[1].id, first.id, second.id])
    }
  })

  it('breaks ties between empty values the same way', () => {
    const list = [row({ name: 'b' }), row({ name: 'a' })]
    expect(sorted(list, 'vendor', 'desc')).toEqual(['a', 'b'])
  })
})

describe('matches', () => {
  const r = row({ name: 'fra1.example.net', vendor: 'Hetzner', tags: ['Backup'], notes: 'needle' })

  it('finds any search field, case-insensitively', () => {
    for (const q of ['FRA1', 'hetz', 'backup']) expect(matches(r, q)).toBe(true)
  })

  it('matches everything for a blank query', () => {
    expect(matches(r, '  ')).toBe(true)
  })

  it('ignores other fields and missing values', () => {
    expect(matches(r, 'needle')).toBe(false)
    expect(matches(row({ vendor: null }), 'null')).toBe(false)
  })
})

describe('tabs', () => {
  const list = [
    row({ name: 'web1', active: true }),
    row({ name: 'web2', active: false }),
    row({ name: 'db1', active: true }),
    row({ name: 'db2', active: false }),
    row({ name: 'db3', active: false }),
  ]

  it('has All, Active and Inactive', () => {
    expect(STATUSES).toEqual(['all', 'active', 'inactive'])
    expect([inTab(list[0], 'all'), inTab(list[0], 'active'), inTab(list[0], 'inactive')]).toEqual([true, true, false])
  })

  it('counts the rows each tab would show for the search', () => {
    expect(tabCounts(list, '')).toEqual({ all: 5, active: 2, inactive: 3 })
    expect(tabCounts(list, 'DB')).toEqual({ all: 3, active: 1, inactive: 2 })
  })
})

describe('ListSearch', () => {
  const defaults = { status: 'active', q: '', sort: undefined, dir: 'asc' }

  it('fills in the defaults and keeps valid values', () => {
    expect(ListSearch.parse({})).toEqual(defaults)
    expect(ListSearch.parse({ status: 'all', q: 'fra', sort: 'cost', dir: 'desc' })).toEqual({
      status: 'all',
      q: 'fra',
      sort: 'cost',
      dir: 'desc',
    })
  })

  it('turns garbage into the defaults, field by field, and reads numbers as text', () => {
    expect(ListSearch.parse({ status: 'x', q: { a: 1 }, sort: 'nope', dir: 'up' })).toEqual(defaults)
    expect(ListSearch.parse({ q: 203 }).q).toBe('203')
  })

  it('accepts only sortable column ids, and drops the direction without one', () => {
    expect(ListSearch.parse({ sort: 'tags', dir: 'desc' })).toEqual(defaults)
    expect(ListSearch.parse({ dir: 'desc' })).toEqual(defaults)
  })
})

describe('fitWidths', () => {
  function sum(widths: number[]) {
    return widths.reduce((a, b) => a + b, 0)
  }

  it('leaves widths that fit, or a hidden frame, unchanged', () => {
    expect(fitWidths([200, 120, 150], 470)).toEqual([200, 120, 150])
    expect(fitWidths([200, 120, 150], 1000)).toEqual([200, 120, 150])
    expect(fitWidths([200, 120, 150], 0)).toEqual([200, 120, 150])
  })

  it('shrinks to fill the frame exactly, every column at least the minimum', () => {
    const shown = fitWidths([200, 120, 150], 401)
    expect(sum(shown)).toBe(401)
    expect(Math.min(...shown)).toBeGreaterThanOrEqual(MIN_WIDTH)
  })

  it('pins columns at the floor and rescales the rest into the remaining space', () => {
    // The domains defaults plus every optional column at 720 px: plain scaling puts several under 48.
    const widths = [260, 140, 150, 120, 160, 150, 100, 220, 180, 120, 100, 120]
    for (const room of [700, 720, 720.6]) {
      const shown = fitWidths(widths, room)
      expect(Math.abs(sum(shown) - room)).toBeLessThanOrEqual(1)
      expect(Math.min(...shown)).toBe(MIN_WIDTH)
      // Wider stays wider.
      expect(shown[0]).toBeGreaterThan(shown[2])
    }
    expect(fitWidths([960, 48, 48, 48], 300)).toEqual([156, 48, 48, 48])
  })

  it('puts every column at the minimum when even that does not fit', () => {
    const shown = fitWidths([960, 100, 100, 100, 100], 200)
    expect(shown).toEqual(Array(5).fill(MIN_WIDTH))
    expect(sum(shown)).toBeGreaterThan(200)
  })
})
