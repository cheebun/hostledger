import { describe, expect, it } from 'vitest'
import { ipVersion, STALE_DAYS, whoisDates, whoisLine } from './format'
import type { WhoisItem } from './schemas'

const DAY = 86_400
// 2026-12-21 00:00:00 UTC
const T = 1_797_811_200

const empty: WhoisItem = {
  address: '203.0.114.7',
  public: true,
  country: null,
  country_code: null,
  region: null,
  city: null,
  asn: null,
  org: null,
  isp: null,
  fetched_at: null,
  last_error_at: null,
  last_error: null,
}
const full: WhoisItem = {
  ...empty,
  country: 'Japan',
  country_code: 'JP',
  region: 'Kanto',
  city: 'Tokyo',
  asn: 2516,
  org: 'KDDI',
  isp: 'KDDI Corporation',
  fetched_at: T,
}

describe('whoisLine', () => {
  it('joins country code, city and region, ASN and organisation', () => {
    expect(whoisLine(full)).toBe('JP · Tokyo, Kanto · AS2516 KDDI')
  })

  it('shows the region once when it equals the city', () => {
    expect(whoisLine({ ...full, region: 'Tokyo' })).toBe('JP · Tokyo · AS2516 KDDI')
  })

  it('falls back to the ISP without an organisation', () => {
    expect(whoisLine({ ...full, org: null })).toBe('JP · Tokyo, Kanto · AS2516 KDDI Corporation')
  })

  it('falls back to the country name without a code', () => {
    expect(whoisLine({ ...full, country_code: null })).toBe('Japan · Tokyo, Kanto · AS2516 KDDI')
  })

  it.each([
    [{ city: null }, 'JP · Kanto · AS2516 KDDI'],
    [{ region: null }, 'JP · Tokyo · AS2516 KDDI'],
    [{ city: null, region: null }, 'JP · AS2516 KDDI'],
    [{ asn: null }, 'JP · Tokyo, Kanto · KDDI'],
    [{ org: null, isp: null }, 'JP · Tokyo, Kanto · AS2516'],
    [{ asn: null, org: null, isp: null }, 'JP · Tokyo, Kanto'],
    [{ country: null, country_code: null }, 'Tokyo, Kanto · AS2516 KDDI'],
    [{ country_code: null, city: null, region: null, asn: null, org: null }, 'Japan · KDDI Corporation'],
  ] satisfies [Partial<WhoisItem>, string][])('leaves out missing parts: %j', (patch, line) => {
    expect(whoisLine({ ...full, ...patch })).toBe(line)
  })

  it('is null when nothing is known', () => {
    expect(whoisLine(empty)).toBeNull()
    expect(whoisLine({ ...empty, public: false, address: '10.0.0.1' })).toBeNull()
    expect(whoisLine({ ...empty, last_error_at: T, last_error: 'lookup failed' })).toBeNull()
  })
})

describe('whoisDates', () => {
  it('has no dates when never looked up', () => {
    expect(whoisDates(empty, T)).toEqual({ lookedUp: null, stale: false, failed: null })
  })

  it('shows the UTC lookup day', () => {
    expect(whoisDates({ ...full, fetched_at: T + DAY - 1 }, T + DAY)).toEqual({
      lookedUp: '2026-12-21',
      stale: false,
      failed: null,
    })
  })

  it('is stale from 90 days', () => {
    expect(STALE_DAYS).toBe(90)
    expect(whoisDates(full, T + 89 * DAY).stale).toBe(false)
    expect(whoisDates(full, T + 90 * DAY - 1).stale).toBe(false)
    expect(whoisDates(full, T + 90 * DAY).stale).toBe(true)
    expect(whoisDates(full, T + 400 * DAY).stale).toBe(true)
  })

  it('is not stale when the clock is behind the lookup', () => {
    expect(whoisDates(full, T - DAY).stale).toBe(false)
  })

  it('shows a failure newer than the success', () => {
    const item = { ...full, last_error_at: T + 3 * DAY, last_error: 'HTTP 500' }
    expect(whoisDates(item, T + 3 * DAY)).toEqual({ lookedUp: '2026-12-21', stale: false, failed: '2026-12-24' })
  })

  it('hides a failure older than (or at) the success', () => {
    expect(whoisDates({ ...full, last_error_at: T - DAY, last_error: 'HTTP 500' }, T).failed).toBeNull()
    expect(whoisDates({ ...full, last_error_at: T, last_error: 'HTTP 500' }, T).failed).toBeNull()
  })

  it('shows a failure without any success', () => {
    const item = { ...empty, last_error_at: T, last_error: 'request timed out' }
    expect(whoisDates(item, T)).toEqual({ lookedUp: null, stale: false, failed: '2026-12-21' })
  })

  it('defaults now to the clock', () => {
    expect(whoisDates({ ...full, fetched_at: 0 }).stale).toBe(true)
  })
})

describe('ipVersion', () => {
  it.each([
    ['192.0.2.1', 'IPv4'],
    ['8.8.8.8', 'IPv4'],
    ['2001:db8::1', 'IPv6'],
    ['::1', 'IPv6'],
    ['::', 'IPv6'],
    // Stored as the canonical IPv6 form, so it is shown as IPv6.
    ['::ffff:192.0.2.1', 'IPv6'],
    ['fe80::1%eth0', 'IPv6'],
    // Not an address: judged by the same rule, never thrown.
    ['', 'IPv4'],
    ['not an ip', 'IPv4'],
    [':', 'IPv6'],
  ])('%j → %s', (address, version) => {
    expect(ipVersion(address)).toBe(version)
  })
})
