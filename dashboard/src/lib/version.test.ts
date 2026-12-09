import { describe, expect, it } from 'vitest'
import { isCompatible } from './version'

describe('isCompatible', () => {
  it.each([
    // dashboard, core, compatible
    ['0.1.0', '0.1.0', true],
    ['0.1.0', '0.1.7', true],
    ['0.1.3', '0.1.0', true],
    ['0.1.0', '0.2.0', false],
    ['0.2.0', '0.1.9', false],
    ['0.1.0', '1.1.0', false],
    ['1.0.0', '1.4.2', true],
    ['1.4.2', '1.0.0', true],
    ['1.0.0', '2.0.0', false],
    ['2.3.0', '1.3.0', false],
    ['10.0.0', '1.0.0', false],
    // dev builds
    ['0.1.0', 'dev', true],
    ['dev', '3.0.0', true],
    ['0.0.0', '5.1.0', true],
    ['0.1.0', '0.0.0', true],
    ['0.1.0', '0.0.0-dev', true],
    // pre-release / build suffixes are ignored
    ['1.2.0', '1.3.0-rc.1', true],
    ['0.1.0-beta.2', '0.1.4', true],
    ['0.1.0', '0.1.0+build.7', true],
    ['0.1.0', '0.2.0-rc.1', false],
    // malformed core (or dashboard) versions: not compatible, the banner shows the raw string
    ['0.1.0', '', false],
    ['0.1.0', 'v0.1.0', false],
    ['0.1.0', '0.1', false],
    ['0.1.0', '1', false],
    ['0.1.0', '0.1.0.0', false],
    ['0.1.0', 'latest', false],
    ['0.1.0', ' 0.1.0', false],
    ['0.1.0', 'DEV', false],
    ['garbage', '0.1.0', false],
  ])('%j with core %j → %s', (dashboard, core, expected) => {
    expect(isCompatible(dashboard, core)).toBe(expected)
  })
})
