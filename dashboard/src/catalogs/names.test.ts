import { describe, expect, it } from 'vitest'
import { takenName } from './names'

const entries = [
  { id: 1, name: 'Hetzner', used: 0 },
  { id: 2, name: 'OVHcloud', used: 3 },
]

describe('takenName', () => {
  it('names the other entry as stored, matched case-insensitively and trimmed', () => {
    expect(takenName(entries, '  hetzner ', 2)).toBe('Hetzner')
    expect(takenName(entries, 'OVHCLOUD', 1)).toBe('OVHcloud')
  })

  it('falls back to the typed name, trimmed, when the list has no match or only the entry itself', () => {
    expect(takenName(entries, ' Vultr ', 1)).toBe('Vultr')
    expect(takenName(entries, 'hetzner', 1)).toBe('hetzner')
    expect(takenName(undefined, 'Vultr', 1)).toBe('Vultr')
  })
})
