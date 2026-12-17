import { describe, expect, it } from 'vitest'
import { strings } from '@/strings'
import { changeText, portText, sizeText } from './format'

const S = strings.servers

describe('sizeText', () => {
  it('shows MB in the largest 1024-based unit that keeps it exact', () => {
    expect(sizeText(512)).toBe('512 MB')
    expect(sizeText(1536)).toBe('1.5 GB')
    expect(sizeText(8 * 1024)).toBe('8 GB')
    expect(sizeText(2 * 1024 * 1024)).toBe('2 TB')
    expect(sizeText(1000)).toBe('1000 MB')
  })
})

describe('portText', () => {
  it('shows Mbit/s below 1000 and 1000-based Gbit/s from there', () => {
    expect(portText(100)).toBe('100 Mbit/s')
    expect(portText(999)).toBe('999 Mbit/s')
    expect(portText(1000)).toBe('1 Gbit/s')
    expect(portText(2500)).toBe('2.5 Gbit/s')
    expect(portText(1234)).toBe('1.234 Gbit/s')
  })
})

describe('changeText', () => {
  it('signs the change since purchase, from basis points', () => {
    expect(changeText(1200)).toBe(S.sincePurchase('+12'))
    expect(changeText(-2000)).toBe(S.sincePurchase('−20'))
    expect(changeText(1250)).toBe(S.sincePurchase('+12.5'))
    expect(changeText(1)).toBe(S.sincePurchase('+0.01'))
    expect(changeText(0)).toBe(S.unchangedSincePurchase)
  })
})
