import { describe, expect, it } from 'vitest'
import { isCreate, pickerItems, type PickerItem } from './picker'

const entries = [
  { id: 1, name: 'Hetzner' },
  { id: 2, name: 'OVHcloud' },
  { id: 3, name: 'Hetzner Cloud' },
]
const names = (items: PickerItem[]) => items.map((i) => (isCreate(i) ? `+${i.name}` : i.name))

describe('pickerItems', () => {
  it('lists every entry for an empty or blank query, with no create option', () => {
    expect(names(pickerItems(entries, ''))).toEqual(['Hetzner', 'OVHcloud', 'Hetzner Cloud'])
    expect(names(pickerItems(entries, '   '))).toEqual(['Hetzner', 'OVHcloud', 'Hetzner Cloud'])
  })

  it('filters by case-insensitive substring of the trimmed query, keeping the order', () => {
    expect(names(pickerItems(entries, 'hetz'))).toEqual(['Hetzner', 'Hetzner Cloud'])
    expect(names(pickerItems(entries, '  CLOUD '))).toEqual(['OVHcloud', 'Hetzner Cloud'])
  })

  it('offers only the create option, with the trimmed typed name, when nothing matches', () => {
    const items = pickerItems(entries, '  Vultr ')
    expect(names(items)).toEqual(['+Vultr'])
    expect(isCreate(items[0])).toBe(true)
  })

  it('offers no create option while anything matches, including an exact match in another case', () => {
    expect(pickerItems(entries, 'HETZNER').some(isCreate)).toBe(false)
  })

  it('offers the create option on an empty catalog', () => {
    expect(names(pickerItems([], 'Frankfurt'))).toEqual(['+Frankfurt'])
  })

  it('never treats an entry as the create option', () => {
    expect(entries.some(isCreate)).toBe(false)
  })
})
