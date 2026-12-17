import { writeFileSync } from 'node:fs'
import { expect, request as playwrightRequest, test as setup } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, AUTH_STATE, SEEDED_SERVER } from './admin'

// Login attempt 1 of the run's budget (see auth.spec.ts).
setup('sign in once and save the session', async ({ request, baseURL }) => {
  const res = await request.post('/api/auth/login', {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    // The core accepts a login only from its own origin when an Origin header is present.
    headers: { Origin: baseURL! },
  })
  expect(res.status()).toBe(200)
  await request.storageState({ path: AUTH_STATE })
})

/** 253 characters, the longest DNS name: four labels of 63, 63, 63 and 61. */
const LONGEST_HOSTNAME = ['a', 'b', 'c'].map((c) => c.repeat(63)).join('.') + `.${'d'.repeat(61)}`

setup('seed a server with long values for the matrix', async ({ baseURL }) => {
  const api = await playwrightRequest.newContext({ baseURL, storageState: AUTH_STATE })
  const session = await (await api.get('/api/auth/session')).json()
  const headers = { 'X-CSRF-Token': session.csrf_token, Origin: baseURL! }
  const post = async (path: string, data: object) => {
    const res = await api.post(path, { data, headers })
    expect(res.status(), await res.text()).toBe(201)
    return (await res.json()) as { id: number }
  }
  // 64 characters each, the catalog maximum, unbroken.
  const entry = (kind: string, c: string) => post(`/api/catalogs/${kind}`, { name: c.repeat(64) })
  const [provider, location, os, label] = await Promise.all([
    entry('providers', 'P'),
    entry('locations', 'L'),
    entry('os', 'O'),
    entry('labels', 'l'),
  ])
  const body = {
    hostname: LONGEST_HOSTNAME,
    plan: 'p'.repeat(128),
    provider_id: provider.id,
    location_id: location.id,
    os_id: os.id,
    virt: 'semi_dedicated',
    cpu_cores: 4096,
    cpu_model: 'c'.repeat(128),
    ram_mb: 1536,
    disks: [
      { size_mb: 1024 * 1024 * 1024, media: 'nvme' },
      { size_mb: 1000, media: 'hdd' },
    ],
    bandwidth_mb: null,
    port_speed_mbps: 2500,
    network_type: 'ipv4_nat_ipv6',
    price_cents: 123_456_789,
    currency: 'USD',
    term: 'triennial',
    next_due_date: '2027-12-31',
    auto_renew: true,
    original_price_cents: 987_654_321,
    original_currency: 'USD',
    original_term: 'triennial',
    flash: true,
    owned_since: '2020-02-29',
    labels: [label.id],
    ips: ['2001:db8:1234:5678:9abc:def0:1234:5678', 'fe80:1:2:3:4:5:6:7', '203.0.113.200'],
    notes: `${'n'.repeat(2000)}\n${'word '.repeat(300)}\nlast line`,
  }
  const server = await post('/api/servers', body)
  // The initial price is set on create; a PUT changes it so the detail page shows a change since purchase.
  const res = await api.put(`/api/servers/${server.id}`, {
    data: { ...body, initial_price_cents: 100_000_000, initial_currency: 'USD' },
    headers,
  })
  expect(res.status(), await res.text()).toBe(200)
  writeFileSync(SEEDED_SERVER, JSON.stringify({ id: server.id, hostname: LONGEST_HOSTNAME }))
  await api.dispose()
})
