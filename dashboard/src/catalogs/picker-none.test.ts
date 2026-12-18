import { describe, expect, it } from 'vitest'
import { isCreate, isNone, pickerItems, type PickerItem } from './picker'

const entries = [
  { id: 1, name: 'Hetzner' },
  { id: 2, name: 'OVHcloud' },
]
const names = (items: PickerItem[]) =>
  items.map((i) => (isCreate(i) ? `+${i.name}` : isNone(i) ? `-${i.name}` : i.name))

describe('pickerItems with a "none" option', () => {
  it('lists it first, before every entry, for a blank query', () => {
    expect(names(pickerItems(entries, '', 'No provider'))).toEqual(['-No provider', 'Hetzner', 'OVHcloud'])
    expect(names(pickerItems(entries, '  ', 'No provider'))).toEqual(['-No provider', 'Hetzner', 'OVHcloud'])
  })

  it('is filtered like an entry, so typing its name finds it and offers no create option', () => {
    expect(names(pickerItems(entries, 'no p', 'No provider'))).toEqual(['-No provider', '+no p'])
    expect(names(pickerItems(entries, ' no provider ', 'No provider'))).toEqual(['-No provider'])
    expect(names(pickerItems(entries, 'hetz', 'No provider'))).toEqual(['Hetzner', '+hetz'])
  })

  it('is offered on an empty catalog', () => {
    expect(names(pickerItems([], '', 'No provider'))).toEqual(['-No provider'])
  })

  it('never shares an id with an entry or the create option, and is neither', () => {
    const items = [...pickerItems(entries, '', 'No provider'), ...pickerItems(entries, 'o', 'No provider').slice(-1)]
    expect(names(items)).toEqual(['-No provider', 'Hetzner', 'OVHcloud', '+o'])
    const ids = items.map((i) => i.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect([isNone(items[0]), isCreate(items[0])]).toEqual([true, false])
  })

  it('is absent unless asked for, as before', () => {
    expect(pickerItems(entries, '').some(isNone)).toBe(false)
    expect(entries.some(isNone)).toBe(false)
  })
})
