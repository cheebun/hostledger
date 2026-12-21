import type { Locator, Page } from '@playwright/test'
import { strings } from '../src/strings'
import {
  expect,
  expectNoHorizontalOverflow,
  expectNoSeriousAxeViolations,
  failedResource,
  settled,
  test,
} from './fixtures'

// Every test creates its own items with fresh random public addresses, so they share the core in parallel. The core
// allows one upstream lookup per second process-wide: a click may get the retry hint because of another test.
test.describe.configure({ mode: 'parallel' })
// The core's 429 for a lookup started inside another's second is a failed request the browser logs.
test.use({ allowedConsoleErrors: [{ text: failedResource('429'), path: '/api/whois/lookup' }] })

const W = strings.whois
const SV = strings.service
function uid() {
  return Math.random().toString(36).slice(2, 8)
}
function main(page: Page) {
  return page.locator('main#main')
}
function ipsCard(page: Page) {
  return main(page).getByRole('region', { name: SV.ips, exact: true })
}
function today() {
  return new Date().toISOString().slice(0, 10)
}
function day(seconds: number) {
  return new Date(seconds * 1000).toISOString().slice(0, 10)
}
function rand(lo: number, hi: number) {
  return lo + Math.floor(Math.random() * (hi - lo + 1))
}

/** A fresh public IPv4 the mock source answers for: `45.*` always succeeds, `46.*` succeeds once, then fails. */
function v4(first: 45 | 46 = 45) {
  return `${first}.${rand(1, 254)}.${rand(1, 254)}.${rand(1, 254)}`
}
/** A fresh public IPv6 in canonical form (no zero group, no leading zeros), with all eight groups when `long`. */
function v6(long = false) {
  function group() {
    return rand(0x1000, 0xffff).toString(16)
  }
  return long ? ['2a0f', ...Array.from({ length: 7 }, group)].join(':') : `2a0f:${group()}::${group()}`
}

/** The mock's line for a successful lookup, numbered by how often the mock was asked for this address. */
function mockLine(n: number) {
  return `JP · Tokyo, Kanto · AS2516 Mock Net ${n}`
}

/** How many lookups the e2e mock source (start-core.mjs, on the core's port + 1) received for `address`. */
async function mockCount(baseURL: string, address: string): Promise<number> {
  const mock = `http://127.0.0.1:${Number(new URL(baseURL).port) + 1}`
  const res = await fetch(`${mock}/__count/${address}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { count: number }).count
}

/** Headers of a cookie write with the page's session; call after the page has loaded. */
async function writeHeaders(page: Page): Promise<Record<string, string>> {
  const session = await (await page.request.get('/api/auth/session')).json()
  return { 'X-CSRF-Token': session.csrf_token, Origin: new URL(page.url()).origin }
}

async function post(page: Page, path: string, data: object): Promise<Record<string, unknown> & { id: number }> {
  const res = await page.request.post(path, { data, headers: await writeHeaders(page) })
  expect(res.status(), await res.text()).toBe(201)
  return res.json()
}

type Kind = 'server' | 'domain' | 'misc'

/** Creates an item of `kind` holding `ips`; returns its detail path and heading. */
async function seed(page: Page, kind: Kind, ips: string[]): Promise<{ path: string; heading: string }> {
  const id = uid()
  const price = { price_cents: 1000, currency: 'USD', term: 'monthly' }
  if (kind === 'server') {
    const [provider, location, os] = await Promise.all(
      ['providers', 'locations', 'os'].map((k) => post(page, `/api/catalogs/${k}`, { name: `Whois-${k}-${id}` })),
    )
    const hostname = `whois-${id}.example.net`
    const s = await post(page, '/api/servers', {
      ...price,
      hostname,
      provider_id: provider.id,
      location_id: location.id,
      os_id: os.id,
      ips,
    })
    return { path: `/servers/${s.id}`, heading: hostname }
  }
  if (kind === 'domain') {
    const registrar = await post(page, '/api/catalogs/providers', { name: `Whois-reg-${id}` })
    const name = `whois-${id}.example`
    const d = await post(page, '/api/domains', { ...price, name, registrar_id: registrar.id, ips })
    return { path: `/domains/${d.id}`, heading: name }
  }
  const name = `Whois ${id}`
  const m = await post(page, '/api/misc', { ...price, name, ips })
  return { path: `/services/${m.id}`, heading: name }
}

/** Opens a detail page and waits for its requests (the whois list included). */
async function open(page: Page, item: { path: string; heading: string }) {
  await page.goto(item.path)
  await expect(main(page).getByRole('heading', { level: 1, name: item.heading })).toBeVisible()
  await page.waitForLoadState('networkidle')
}

/** The IPs card's row of `address`. */
function row(page: Page, address: string): Locator {
  return ipsCard(page).getByRole('listitem').filter({ has: page.getByText(address, { exact: true }) })
}

/** Clicks the row's `name` button until `done` shows: another test's lookup may take this second first (429). */
async function clickUntil(page: Page, address: string, name: (ip: string) => string, done: Locator) {
  await expect(async () => {
    await row(page, address).getByRole('button', { name: name(address), exact: true }).click({ timeout: 5_000 })
    await expect(done).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
}

/** Signs in through the saved session and lands on a page, so API writes carry an origin. */
async function start(page: Page) {
  await page.goto('/servers')
  await page.waitForLoadState('networkidle')
}

test('each address shows its IPv4 / IPv6 badge, then the address and its state, on all three detail pages', async ({
  page,
}) => {
  await start(page)
  const [a4, a6] = [v4(), v6()]
  const ips = ['203.0.113.4', '2001:db8::1', a4, a6]
  for (const kind of ['server', 'domain', 'misc'] as const) {
    await open(page, await seed(page, kind, ips))
    // The full row, in reading order: badge, address, state, then the button of a public address.
    await expect(ipsCard(page).getByRole('listitem')).toHaveText(
      [
        `IPv4 203.0.113.4 ${W.notPublic}`,
        `IPv6 2001:db8::1 ${W.notPublic}`,
        `IPv4 ${a4} ${W.notLookedUp} ${W.lookUp}`,
        `IPv6 ${a6} ${W.notLookedUp} ${W.lookUp}`,
      ],
      { useInnerText: true },
    )
    // Private addresses are never sent: no button on their rows.
    for (const ip of ['203.0.113.4', '2001:db8::1']) await expect(row(page, ip).getByRole('button')).toHaveCount(0)
    for (const ip of [a4, a6]) {
      await expect(row(page, ip).getByRole('button', { name: W.lookUpName(ip), exact: true })).toBeVisible()
    }
    // The source note names the e2e mock's host, never ipwho.is.
    await expect(ipsCard(page).getByText(W.source('127.0.0.1'), { exact: true })).toBeVisible()
  }
})

test('look up shows the line and date, survives a reload, is shared with another item; Refresh asks again', async ({
  page,
  baseURL,
}) => {
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))
  await start(page)
  const [a4, a6] = [v4(), v6()]
  const server = await seed(page, 'server', [a4, a6])
  const domain = await seed(page, 'domain', [a4])
  await open(page, server)

  await clickUntil(page, a4, W.lookUpName, row(page, a4).getByText(mockLine(1), { exact: true }))
  await expect(row(page, a4).getByText(W.lookedUp(today()), { exact: true })).toBeVisible()
  await expect(row(page, a4).getByRole('button', { name: W.refreshName(a4), exact: true })).toBeVisible()
  expect(await mockCount(baseURL!, a4)).toBe(1)

  // IPv6 goes through the same path.
  await clickUntil(page, a6, W.lookUpName, row(page, a6).getByText(mockLine(1), { exact: true }))
  expect(await mockCount(baseURL!, a6)).toBe(1)

  // Stored: a reload reads it back without asking the source.
  await page.reload()
  await expect(main(page).getByRole('heading', { level: 1, name: server.heading })).toBeVisible()
  await expect(row(page, a4).getByText(mockLine(1), { exact: true })).toBeVisible()
  await page.waitForLoadState('networkidle')

  // One result per address: the domain holding the same IP shows it without a lookup.
  await open(page, domain)
  await expect(row(page, a4)).toHaveText(
    `IPv4 ${a4} ${mockLine(1)} ${W.lookedUp(today())} ${W.refresh}`,
    { useInnerText: true },
  )
  expect(await mockCount(baseURL!, a4)).toBe(1)

  await clickUntil(page, a4, W.refreshName, row(page, a4).getByText(mockLine(2), { exact: true }))
  expect(await mockCount(baseURL!, a4)).toBe(2)

  // The browser only ever talks to the core; the core only to the mock (counted above).
  const origin = new URL(baseURL!).origin
  expect(requests.filter((u) => new URL(u).origin !== origin)).toEqual([])
})

test('a failed lookup keeps the old line and shows the failure', async ({ page, baseURL }) => {
  await start(page)
  const ip = v4(46)
  await open(page, await seed(page, 'misc', [ip]))

  await clickUntil(page, ip, W.lookUpName, row(page, ip).getByText(mockLine(1), { exact: true }))
  await clickUntil(page, ip, W.refreshName, row(page, ip).getByText(W.failed(today()), { exact: true }))
  await expect(row(page, ip)).toHaveText(
    `IPv4 ${ip} ${W.failed(today())} ${mockLine(1)} ${W.lookedUp(today())} ${W.refresh}`,
    { useInnerText: true },
  )
  expect(await mockCount(baseURL!, ip)).toBe(2)
})

test('a fast second click shows the retry hint', async ({ page }) => {
  await start(page)
  const [a, b] = [v4(), v4()]
  await open(page, await seed(page, 'server', [a, b]))
  // Two lookups inside one second: the core answers the later one (or both, if another test went first) with 429.
  await row(page, a).getByRole('button', { name: W.lookUpName(a), exact: true }).click()
  await row(page, b).getByRole('button', { name: W.lookUpName(b), exact: true }).click()
  await expect(ipsCard(page).getByRole('status').filter({ hasText: /^Try again in \d+ seconds?\.$/ }).first()).toBeVisible()
})

test('with lookups switched off: badges and stored results, no buttons (GET mocked)', async ({ page }) => {
  // The e2e core has lookups on; a second core with them off is not worth its start-up, so the GET is mocked.
  await start(page)
  const [old, failed, never] = [v4(), v6(), v4()]
  const now = Math.floor(Date.now() / 1000)
  const blank = {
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
  const data = { country: 'Japan', country_code: 'JP', region: 'Kanto', city: 'Tokyo', asn: 2516, org: 'Old Net' }
  const items = [
    { ...blank, ...data, address: old, public: true, fetched_at: now - 200 * 86_400 },
    {
      ...blank,
      ...data,
      address: failed,
      public: true,
      fetched_at: now - 30 * 86_400,
      last_error_at: now - 86_400,
      last_error: 'HTTP 500',
    },
    { ...blank, address: never, public: true },
    { ...blank, address: '10.0.0.1', public: false },
  ]
  await page.route(/\/api\/whois\?/, (route) => route.fulfill({ json: { enabled: false, source: null, items } }))
  await open(page, await seed(page, 'domain', [old, failed, never, '10.0.0.1']))

  const line = 'JP · Tokyo, Kanto · AS2516 Old Net'
  await expect(ipsCard(page).getByRole('listitem')).toHaveText(
    [
      `IPv4 ${old} ${line} ${W.lookedUp(day(now - 200 * 86_400))} · ${W.stale}`,
      `IPv6 ${failed} ${W.failed(day(now - 86_400))} ${line} ${W.lookedUp(day(now - 30 * 86_400))}`,
      `IPv4 ${never} ${W.notLookedUp}`,
      `IPv4 10.0.0.1 ${W.notPublic}`,
    ],
    { useInnerText: true },
  )
  await expect(ipsCard(page).getByRole('button')).toHaveCount(0)
  await expect(ipsCard(page).getByText(W.disabled, { exact: true })).toBeVisible()
  await expect(ipsCard(page).getByText(W.source('127.0.0.1'))).toHaveCount(0)
})

/** Visible interactive elements in the IPs card smaller than 44 × 44, described by tag, name and size. */
async function smallTargets(page: Page) {
  await settled(page)
  return ipsCard(page).evaluate((card) =>
    [...card.querySelectorAll<HTMLElement>('a[href], button, [role=button], [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width < 44 || rect.height < 44)
      .map(({ el, rect }) => {
        const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)
        return `<${el.tagName.toLowerCase()}> "${name}" ${Math.round(rect.width)}×${Math.round(rect.height)}`
      }),
  )
}

test('the IPs card passes axe, keeps 44 px targets and fits 320 px', async ({ page }) => {
  await start(page)
  const [looked, long] = [v4(), v6(true)]
  const item = await seed(page, 'server', ['203.0.113.4', looked, long])
  await open(page, item)
  await clickUntil(page, looked, W.lookUpName, row(page, looked).getByText(mockLine(1), { exact: true }))

  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(row(page, long).getByRole('button', { name: W.lookUpName(long), exact: true })).toBeVisible()
    expect(await smallTargets(page)).toEqual([])
    await expectNoHorizontalOverflow(page)
    await expectNoSeriousAxeViolations(page)
  }
})
