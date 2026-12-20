import { writeFileSync } from 'node:fs'
import { expect, request as playwrightRequest, test as setup } from '@playwright/test'
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  AUTH_STATE,
  SEEDED_DOMAIN,
  SEEDED_LIST,
  SEEDED_LIST_DOMAINS,
  SEEDED_LIST_MISC,
  SEEDED_LIST_SERVERS,
  SEEDED_MISC,
  SEEDED_SERVER,
  SEEDED_SERVICE_LIST,
} from './admin'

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

/** An API client on the saved session, with the write headers and a `post` that expects `201`. */
async function signedInApi(baseURL: string) {
  const api = await playwrightRequest.newContext({ baseURL, storageState: AUTH_STATE })
  const session = await (await api.get('/api/auth/session')).json()
  const headers = { 'X-CSRF-Token': session.csrf_token, Origin: baseURL }
  const post = async (path: string, data: object) => {
    const res = await api.post(path, { data, headers })
    expect(res.status(), await res.text()).toBe(201)
    return (await res.json()) as { id: number }
  }
  return { api, headers, post }
}

setup('seed a server with long values for the matrix', async ({ baseURL }) => {
  const { api, headers, post } = await signedInApi(baseURL!)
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

setup('seed a domain with long values for the matrix', async ({ baseURL }) => {
  const { api, post } = await signedInApi(baseURL!)
  // 64 characters each, the catalog maximum, unbroken; other letters than the server's entries.
  const [registrar, label] = await Promise.all([
    post('/api/catalogs/providers', { name: 'R'.repeat(64) }),
    post('/api/catalogs/labels', { name: 'm'.repeat(64) }),
  ])
  const domain = await post('/api/domains', {
    name: LONGEST_HOSTNAME,
    registrar_id: registrar.id,
    ns1: LONGEST_HOSTNAME,
    ns2: `ns2.${'n'.repeat(63)}.example`,
    ns3: 'ns3.example.net',
    price_cents: 123_456_789,
    currency: 'USD',
    term: 'triennial',
    next_due_date: '2027-12-31',
    auto_renew: true,
    original_price_cents: 987_654_321,
    original_currency: 'USD',
    original_term: 'triennial',
    active: false,
    owned_since: '2020-02-29',
    labels: [label.id],
    ips: ['2001:db8:1234:5678:9abc:def0:1234:5678', 'fe80:1:2:3:4:5:6:7', '203.0.113.200'],
    notes: `${'n'.repeat(2000)}\n${'word '.repeat(300)}\nlast line`,
  })
  writeFileSync(SEEDED_DOMAIN, JSON.stringify({ id: domain.id, name: LONGEST_HOSTNAME }))
  await api.dispose()
})

setup('seed a misc service without a provider and with long values for the matrix', async ({ baseURL }) => {
  const { api, post } = await signedInApi(baseURL!)
  // 64 characters, the catalog maximum, unbroken; another letter than the server's and domain's labels.
  const label = await post('/api/catalogs/labels', { name: 'k'.repeat(64) })
  // 255 characters, the name maximum, unbroken.
  const name = 's'.repeat(255)
  const misc = await post('/api/misc', {
    name,
    provider_id: null,
    price_cents: 123_456_789,
    currency: 'USD',
    term: 'triennial',
    next_due_date: '2027-12-31',
    auto_renew: true,
    original_price_cents: 987_654_321,
    original_currency: 'USD',
    original_term: 'triennial',
    active: false,
    owned_since: '2020-02-29',
    labels: [label.id],
    ips: ['2001:db8:1234:5678:9abc:def0:1234:5678', 'fe80:1:2:3:4:5:6:7', '203.0.113.200'],
    notes: `${'n'.repeat(2000)}\n${'word '.repeat(300)}\nlast line`,
  })
  writeFileSync(SEEDED_MISC, JSON.stringify({ id: misc.id, name }))
  await api.dispose()
})

setup('seed the read-only list dataset', async ({ baseURL }) => {
  const { api, post } = await signedInApi(baseURL!)
  const tag = `run${Date.now().toString(36)}`
  const catalog = (kind: string, name: string) => post(`/api/catalogs/${kind}`, { name: `${name} ${tag}` })
  // foxtrot's label: 63 characters, unbroken.
  const longLabel = `label-${tag}-`.padEnd(63, 'l')
  const [location, os, label, ...providers] = await Promise.all([
    catalog('locations', 'List location'),
    catalog('os', 'List OS'),
    post('/api/catalogs/labels', { name: longLabel }),
    ...['A', 'B', 'C'].map((p) => catalog('providers', `List ${p}`)),
  ])
  const providerId = { A: providers[0].id, B: providers[1].id, C: providers[2].id }
  const ids: number[] = []
  // One at a time, so ids follow the table order.
  for (const { name, suffix, provider, ...rest } of SEEDED_LIST_SERVERS) {
    const body = { ...rest, hostname: `${name}-${tag}${suffix}`, provider_id: providerId[provider] }
    const labels = name === 'foxtrot' ? [label.id] : []
    ids.push((await post('/api/servers', { ...body, labels, location_id: location.id, os_id: os.id })).id)
  }

  // Asserted once here, so list tests can rely on it.
  const res = await api.get('/api/servers?status=all&limit=1000')
  expect(res.status()).toBe(200)
  const seen = ((await res.json()).items as Record<string, unknown>[])
    .filter((s) => String(s.hostname).includes(tag))
    .map(({ id, hostname, active, keep, promo, flash, currency, term, monthly_cents, labels }) => ({
      id, hostname, active, keep, promo, flash, currency, term, converted: monthly_cents != null,
      labels: (labels as { name: string }[]).map((l) => l.name),
    }))
  expect(seen.sort((a, b) => Number(a.id) - Number(b.id))).toEqual(
    SEEDED_LIST_SERVERS.map((s, i) => ({
      id: ids[i],
      hostname: `${s.name}-${tag}${s.suffix}`,
      active: s.active,
      keep: s.keep,
      promo: s.promo,
      flash: s.flash,
      currency: s.currency,
      term: s.term,
      converted: s.currency === 'USD' && s.term !== 'one_time',
      labels: s.name === 'foxtrot' ? [longLabel] : [],
    })),
  )
  writeFileSync(SEEDED_LIST, JSON.stringify({ tag, ids }))
  await api.dispose()
})

type SeededDomain = (typeof SEEDED_LIST_DOMAINS)[number]
type SeededMisc = (typeof SEEDED_LIST_MISC)[number]

setup('seed the read-only domain and misc list datasets', async ({ baseURL }) => {
  const { api, post } = await signedInApi(baseURL!)
  // Another prefix than the servers' tag, so the two never collide.
  const tag = `svc${Date.now().toString(36)}`
  const longLabel = `label-${tag}-`.padEnd(63, 'l')
  const [label, ...providers] = await Promise.all([
    post('/api/catalogs/labels', { name: longLabel }),
    ...['A', 'B', 'C'].map((p) => post('/api/catalogs/providers', { name: `List ${p} ${tag}` })),
  ])
  const providerId = { A: providers[0].id, B: providers[1].id, C: providers[2].id }
  function labelsOf(name: string) {
    return name === 'foxtrot' ? [label.id] : []
  }
  function domainName(d: SeededDomain) {
    return `${d.name}-${tag}.${d.suffix}`
  }
  function nameservers(d: SeededDomain) {
    return d.nameservers.map((ns) => `${ns}-${tag}.example`)
  }
  function miscName(m: SeededMisc) {
    return `${m.name}-${tag}${m.suffix}`
  }

  // One at a time, so ids follow the table order.
  const domains: number[] = []
  for (const d of SEEDED_LIST_DOMAINS) {
    const [ns1 = null, ns2 = null] = nameservers(d)
    const { active, auto_renew, price_cents, currency, term } = d
    const body = { active, auto_renew, price_cents, currency, term, name: domainName(d), ns1, ns2, ns3: null }
    const registrar_id = providerId[d.registrar]
    domains.push((await post('/api/domains', { ...body, registrar_id, labels: labelsOf(d.name) })).id)
  }
  const misc: number[] = []
  for (const m of SEEDED_LIST_MISC) {
    const { name, suffix, provider, ...rest } = m
    const body = { ...rest, name: miscName(m), provider_id: provider && providerId[provider] }
    misc.push((await post('/api/misc', { ...body, labels: labelsOf(name) })).id)
  }

  // Asserted once here, so list tests can rely on them.
  async function stored(path: string) {
    const res = await api.get(`${path}?status=all&limit=1000`)
    expect(res.status()).toBe(200)
    return ((await res.json()).items as Record<string, unknown>[])
      .filter((r) => String(r.name).includes(tag))
      .sort((a, b) => Number(a.id) - Number(b.id))
  }
  function common({ id, name, active, auto_renew, currency, term, monthly_cents, labels }: Record<string, unknown>) {
    return {
      id, name, active, auto_renew, currency, term, converted: monthly_cents != null,
      labels: (labels as { name: string }[]).map((l) => l.name),
    }
  }
  function expected(s: SeededDomain | SeededMisc, id: number, name: string) {
    return {
      id,
      name,
      active: s.active,
      auto_renew: s.auto_renew,
      currency: s.currency,
      term: s.term,
      converted: s.currency === 'USD' && s.term !== 'one_time',
      labels: s.name === 'foxtrot' ? [longLabel] : [],
    }
  }

  expect(
    (await stored('/api/domains')).map((d) => ({
      ...common(d),
      suffix: d.suffix,
      registrar: (d.registrar as { name: string }).name,
      nameservers: [d.ns1, d.ns2, d.ns3].filter((ns) => ns !== null),
    })),
  ).toEqual(
    SEEDED_LIST_DOMAINS.map((d, i) => ({
      ...expected(d, domains[i], domainName(d)),
      suffix: d.suffix,
      registrar: `List ${d.registrar} ${tag}`,
      nameservers: nameservers(d),
    })),
  )
  expect(
    (await stored('/api/misc')).map((m) => ({
      ...common(m),
      provider: (m.provider as { name: string } | null)?.name ?? null,
    })),
  ).toEqual(
    SEEDED_LIST_MISC.map((m, i) => ({
      ...expected(m, misc[i], miscName(m)),
      provider: m.provider && `List ${m.provider} ${tag}`,
    })),
  )
  writeFileSync(SEEDED_SERVICE_LIST, JSON.stringify({ tag, domains, misc }))
  await api.dispose()
})
