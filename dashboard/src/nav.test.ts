import { describe, expect, it } from 'vitest'
import { activeOptions, CATALOG_KINDS, catalogEntry, nav, navGroups } from './nav'
import { strings } from './strings'

describe('nav', () => {
  it('flattens every group in order, each route once', () => {
    expect(nav).toEqual(navGroups.flatMap((g) => g.entries))
    expect(new Set(nav.map((n) => n.to)).size).toBe(nav.length)
    expect(nav.slice(0, 5).map((n) => n.to)).toEqual(['/', '/servers', '/domains', '/services', '/settings'])
  })

  it('has a Catalogs group with the four kinds, each on its own path', () => {
    const catalogs = navGroups.find((g) => g.label === strings.nav.catalogs)
    expect(catalogs?.entries.map((e) => [e.kind, e.to])).toEqual(
      CATALOG_KINDS.map((kind) => [kind, `/catalogs/${kind}`]),
    )
    // Only catalog entries carry a kind.
    expect(nav.filter((n) => n.kind).length).toBe(CATALOG_KINDS.length)
  })

  it('marks every entry active on its sub-pages except `/`, which only matches itself', () => {
    expect(nav.filter((n) => activeOptions(n.to).exact).map((n) => n.to)).toEqual(['/'])
    expect(activeOptions('/catalogs/os')).toEqual({ exact: false })
  })

  it('finds a catalog entry by kind and nothing for anything else', () => {
    expect(catalogEntry('os')?.label).toBe(strings.nav.os)
    for (const other of ['nope', 'servers', 'OS', '', 'counts']) expect(catalogEntry(other)).toBeUndefined()
  })
})
