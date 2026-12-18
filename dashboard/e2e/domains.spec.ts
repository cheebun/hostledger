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

// Every test seeds or creates its own uniquely named entries, so they can share the core's database in parallel.
test.describe.configure({ mode: 'parallel' })

const D = strings.domains
const SV = strings.service
const P = strings.picker
const PR = strings.price
const uid = () => Math.random().toString(36).slice(2, 8)
const main = (page: Page) => page.locator('main#main')
const field = (page: Page, label: string) => main(page).getByLabel(label, { exact: true })
const picker = (page: Page, label: string) => main(page).getByRole('combobox', { name: new RegExp(`^${label}\\b`) })
// By role: the Price section is labelled "Price" too.
const amount = (page: Page) => main(page).getByRole('textbox', { name: PR.amount, exact: true })
const chips = (page: Page) => main(page).getByRole('list', { name: SV.ips }).getByRole('listitem')

/** Opens the new-domain form and waits for its requests: a reload or navigation that cuts one off is a page error on
 * WebKit. */
async function openNew(page: Page) {
  await page.goto('/domains/new')
  await expect(main(page).getByRole('heading', { level: 1, name: D.new })).toBeVisible()
  await page.waitForLoadState('networkidle')
}

/** Headers of a cookie write with the page's session; call after the page has loaded. */
async function writeHeaders(page: Page): Promise<Record<string, string>> {
  const session = await (await page.request.get('/api/auth/session')).json()
  return { 'X-CSRF-Token': session.csrf_token, Origin: new URL(page.url()).origin }
}

/** Creates a catalog entry through the API with the page's session; call after the page has loaded. */
async function seed(page: Page, kind: string, name: string): Promise<{ id: number; name: string }> {
  const res = await page.request.post(`/api/catalogs/${kind}`, { data: { name }, headers: await writeHeaders(page) })
  expect(res.status(), await res.text()).toBe(201)
  return res.json()
}

type Saved = Record<string, unknown> & { id: number; name: string }

/** Creates a domain with a fresh registrar through the API; `body` adds or overrides fields. */
async function seedDomain(page: Page, body: Record<string, unknown> = {}): Promise<Saved> {
  const id = uid()
  const registrar = await seed(page, 'providers', `Reg-${id}`)
  const res = await page.request.post('/api/domains', {
    data: {
      name: `seed-${id}.example`,
      registrar_id: registrar.id,
      price_cents: 1200,
      currency: 'USD',
      term: 'annual',
      ...body,
    },
    headers: await writeHeaders(page),
  })
  expect(res.status(), await res.text()).toBe(201)
  return res.json()
}

async function readDomain(page: Page, id: number): Promise<Saved> {
  const res = await page.request.get(`/api/domains/${id}`)
  expect(res.status()).toBe(200)
  return res.json()
}

const savedId = (page: Page) => Number(new URL(page.url()).pathname.split('/').at(-1))

/** Picks `name` in a picker; `create` picks the `Create "<name>"` option. Closes a multi picker afterwards. */
async function pick(page: Page, label: string, name: string, create = false) {
  await picker(page, label).click()
  await page.getByRole('combobox', { name: P.search(label), exact: true }).fill(name)
  await page.getByRole('option', { name: create ? P.create(name) : name, exact: true }).click()
  if (label === SV.labels) await page.keyboard.press('Escape')
  await expect(picker(page, label)).toContainText(name)
}

/** Visible interactive elements in the page body smaller than 44 × 44 (the matrix's rule, until Task 10 adds these
 * pages to it), described by tag, name and size. */
async function smallTargets(page: Page) {
  await settled(page)
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        'main :is(a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=combobox], ' +
          '[role=switch], [tabindex]:not([tabindex="-1"]))',
      ),
    ]
      .filter((el) => !el.closest('[inert]'))
      .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      .filter((el) => getComputedStyle(el).clipPath === 'none')
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width < 44 || rect.height < 44)
      .map(({ el, rect }) => {
        const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)
        return `<${el.tagName.toLowerCase()}> "${name}" ${Math.round(rect.width)}×${Math.round(rect.height)}`
      }),
  )
}

test.describe('the domain form', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  test('the domains page links to the form: Expires, Annual, no Promo / Flash / Keep / initial price', async ({
    page,
  }) => {
    await page.goto('/domains')
    await page.waitForLoadState('networkidle')
    await main(page).getByRole('link', { name: D.new }).click()
    await expect(page).toHaveURL(/\/domains\/new$/)
    await expect(main(page).getByRole('heading', { level: 1, name: D.new })).toBeVisible()
    await page.waitForLoadState('networkidle')
    for (const section of [D.sections.domain, SV.sections.price, D.sections.status, SV.sections.more]) {
      await expect(main(page).getByRole('heading', { level: 2, name: section })).toBeVisible()
    }
    await expect(field(page, D.expires)).toHaveAttribute('type', 'date')
    await expect(main(page).getByRole('combobox', { name: PR.term, exact: true })).toContainText(PR.terms.annual)
    for (const label of [D.name, D.nameserver(1), D.nameserver(2), D.nameserver(3)]) {
      await expect(field(page, label)).toHaveAttribute('type', 'text')
      await expect(field(page, label)).toHaveAttribute('autocapitalize', 'none')
      await expect(field(page, label)).toHaveAttribute('spellcheck', 'false')
    }
    await expect(main(page).getByRole('switch', { name: SV.active, exact: true })).toBeChecked()
    for (const absent of [strings.servers.promo, strings.servers.flash, strings.servers.keep]) {
      await expect(main(page).getByRole('switch', { name: absent })).toHaveCount(0)
    }
    await expect(main(page).getByText(strings.servers.initial)).toHaveCount(0)
    await expect(main(page).getByRole('button', { name: strings.servers.changeInitial })).toHaveCount(0)

    // An empty Save names every required field at once, focuses Name and sends nothing.
    const posts: string[] = []
    page.on('request', (r) => r.method() === 'POST' && posts.push(r.url()))
    await main(page).getByRole('button', { name: SV.save }).click()
    await expect(field(page, D.name)).toBeFocused()
    await expect(field(page, D.name)).toHaveAccessibleDescription(D.errors.required.name)
    await expect(picker(page, D.registrar)).toHaveAccessibleDescription(D.errors.required.registrar)
    await expect(amount(page)).toHaveAccessibleDescription(PR.amountErrors.required)
    await expect(main(page).locator('[aria-invalid="true"]')).toHaveCount(3)
    expect(posts).toEqual([])

    // Cancel goes back where the user came from.
    await main(page).getByRole('button', { name: SV.cancel }).click()
    await expect(page).toHaveURL(/\/domains$/)
  })

  test('creates a domain with every section in one request; names are checked on blur', async ({ page }) => {
    const id = uid()
    await openNew(page)
    const registrar = await seed(page, 'providers', `Reg-${id}`)
    await page.reload()
    await page.waitForLoadState('networkidle')

    // Checked on blur with the core's rules; the message goes once the field changes.
    await field(page, D.name).fill('https://example.com/')
    await field(page, D.name).blur()
    await expect(field(page, D.name)).toHaveAttribute('aria-invalid', 'true')
    await expect(field(page, D.name)).toHaveAccessibleDescription(D.errors.name)
    await field(page, D.name).fill(`Shop-${id}.Example.`)
    await expect(field(page, D.name)).not.toHaveAttribute('aria-invalid', 'true')
    await field(page, D.name).blur()
    await expect(field(page, D.name)).not.toHaveAttribute('aria-invalid', 'true')
    await field(page, D.nameserver(1)).fill('192.0.2.1')
    await field(page, D.nameserver(1)).blur()
    await expect(field(page, D.nameserver(1))).toHaveAccessibleDescription(D.errors.name)
    await field(page, D.nameserver(1)).fill('NS1.Example.NET.')
    await field(page, D.nameserver(2)).fill('ns2.example.net')

    await pick(page, D.registrar, registrar.name)
    await amount(page).fill('9.99')
    await field(page, D.expires).fill('2027-03-01')
    await main(page).getByRole('switch', { name: PR.autoRenew }).click()
    await main(page).getByRole('switch', { name: SV.active, exact: true }).click()
    await field(page, SV.ownedSince).fill('2024-03-01')

    await pick(page, SV.labels, `dns-${id}`, true)
    const ip = field(page, SV.ipInput)
    await ip.fill('203.0.113.9')
    await ip.press('Enter')
    await ip.fill('2001:DB8::9')
    await main(page).getByRole('button', { name: SV.addIp }).click()
    await expect(chips(page)).toHaveText(['203.0.113.9', '2001:db8::9'])
    await field(page, SV.notes).fill('renew by hand\nsecond line')

    const posts: string[] = []
    page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/api/domains') && posts.push(r.url()))
    await main(page).getByRole('button', { name: SV.save }).click()
    await expect(page).toHaveURL(/\/domains\/\d+$/)
    expect(posts).toHaveLength(1)
    expect(await readDomain(page, savedId(page))).toMatchObject({
      name: `shop-${id}.example`,
      registrar: { id: registrar.id, name: registrar.name },
      ns1: 'ns1.example.net',
      ns2: 'ns2.example.net',
      ns3: null,
      price_cents: 999,
      currency: 'USD',
      term: 'annual',
      next_due_date: '2027-03-01',
      auto_renew: true,
      original_price_cents: null,
      active: false,
      owned_since: '2024-03-01',
      labels: [{ name: `dns-${id}` }],
      ips: ['203.0.113.9', '2001:db8::9'],
      notes: 'renew by hand\nsecond line',
    })
  })

  test('edit shows the stored values and replaces labels and IPs', async ({ page }) => {
    const id = uid()
    await page.goto('/domains')
    await page.waitForLoadState('networkidle')
    const [kept, dropped] = [await seed(page, 'labels', `keep-${id}`), await seed(page, 'labels', `drop-${id}`)]
    const domain = await seedDomain(page, {
      ns1: 'ns1.example.org',
      next_due_date: '2027-05-20',
      labels: [kept.id, dropped.id],
      ips: ['203.0.113.10', '2001:db8::10'],
    })
    await page.goto(`/domains/${domain.id}/edit`)
    await expect(main(page).getByRole('heading', { level: 1, name: D.edit })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(field(page, D.name)).toHaveValue(domain.name)
    await expect(field(page, D.nameserver(1))).toHaveValue('ns1.example.org')
    await expect(field(page, D.expires)).toHaveValue('2027-05-20')
    await expect(amount(page)).toHaveValue('12.00')
    await expect(chips(page)).toHaveText(['203.0.113.10', '2001:db8::10'])

    await picker(page, SV.labels).click()
    await page.getByRole('option', { name: dropped.name, exact: true }).click()
    await page.keyboard.press('Escape')
    await pick(page, SV.labels, `new-${id}`, true)
    await main(page).getByRole('button', { name: SV.removeIp('203.0.113.10') }).click()
    await field(page, SV.ipInput).fill('198.51.100.7')
    await field(page, SV.ipInput).press('Enter')
    await field(page, D.nameserver(1)).fill('')

    await main(page).getByRole('button', { name: SV.save }).click()
    await expect(page).toHaveURL(new RegExp(`/domains/${domain.id}$`))
    expect(await readDomain(page, domain.id)).toMatchObject({
      name: domain.name,
      ns1: null,
      next_due_date: '2027-05-20',
      labels: [{ name: kept.name }, { name: `new-${id}` }],
      ips: ['2001:db8::10', '198.51.100.7'],
    })
  })

  test.describe('a duplicate name', () => {
    test.use({ allowedConsoleErrors: [{ text: failedResource('422'), path: '/api/domains' }] })

    test("in another case gets the core's 422 under Name, with focus", async ({ page }) => {
      await openNew(page)
      const existing = await seedDomain(page)
      await page.reload()
      await page.waitForLoadState('networkidle')
      await field(page, D.name).fill(existing.name.toUpperCase())
      await pick(page, D.registrar, (existing.registrar as { name: string }).name)
      await amount(page).fill('1')
      await main(page).getByRole('button', { name: SV.save }).click()
      await expect(field(page, D.name)).toBeFocused()
      await expect(field(page, D.name)).toHaveAttribute('aria-invalid', 'true')
      await expect(field(page, D.name)).toHaveAccessibleDescription(D.errors.core['already exists'])
      await expect(page).toHaveURL(/\/domains\/new$/)
      await expect(main(page).getByRole('alert')).toHaveCount(0)
    })
  })

  test('at 320 px the form with long values has no overflow, 44 px targets and is axe clean', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await page.goto('/domains')
    await page.waitForLoadState('networkidle')
    const label = await seed(page, 'labels', `${'l'.repeat(56)}-${uid()}`)
    const long = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(50)}-${uid()}.example`
    const domain = await seedDomain(page, {
      name: long,
      ns1: `ns1.${'n'.repeat(63)}.${'s'.repeat(63)}.example`,
      labels: [label.id],
      ips: ['2001:db8:1234:5678:9abc:def0:1234:5678', '203.0.113.200'],
      notes: 'n'.repeat(2000),
    })
    await page.goto(`/domains/${domain.id}/edit`)
    await expect(main(page).getByRole('heading', { level: 1, name: D.edit })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expectNoHorizontalOverflow(page)
    expect(await smallTargets(page)).toEqual([])
    await expectNoSeriousAxeViolations(page)

    await openNew(page)
    await main(page).getByRole('button', { name: SV.save }).click()
    await expectNoHorizontalOverflow(page)
    expect(await smallTargets(page)).toEqual([])
    await expectNoSeriousAxeViolations(page)
  })
})

test.describe('the domain detail page and list', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  const card = (page: Page, title: string) => main(page).getByRole('region', { name: title, exact: true })
  /** The value next to a term in a card's description list. */
  const value = (scope: Locator, term: string) =>
    scope
      .getByRole('term')
      .filter({ hasText: new RegExp(`^${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
      .locator('xpath=following-sibling::dd[1]')

  /** Opens the list and waits for its requests, so the page can seed through the API. */
  async function openList(page: Page) {
    await page.goto('/domains')
    await expect(main(page).getByRole('heading', { level: 1, name: strings.nav.domains })).toBeVisible()
    await page.waitForLoadState('networkidle')
  }

  test('shows every saved field and the computed money', async ({ page }) => {
    const id = uid()
    await openList(page)
    const [a, b] = [await seed(page, 'labels', `zeta-${id}`), await seed(page, 'labels', `Alpha-${id}`)]
    const notes = 'first line\n<b>not bold</b>\nthird line'
    const domain = await seedDomain(page, {
      ns1: 'ns1.example.net',
      ns2: 'ns2.example.net',
      price_cents: 1250,
      term: 'monthly',
      next_due_date: '2027-01-15',
      auto_renew: true,
      original_price_cents: 2500,
      original_currency: 'USD',
      original_term: 'monthly',
      owned_since: '2025-06-01',
      labels: [a.id, b.id],
      ips: ['203.0.113.4', '2001:db8::1'],
      notes,
    })

    await page.goto(`/domains/${domain.id}`)
    await expect(main(page).getByRole('heading', { level: 1, name: domain.name })).toBeVisible()
    await expect(main(page).getByText(SV.inactive, { exact: true })).toHaveCount(0)

    const dom = card(page, D.sections.domain)
    await expect(value(dom, D.registrar)).toHaveText((domain.registrar as { name: string }).name)
    await expect(value(dom, D.nameservers).getByRole('listitem')).toHaveText(['ns1.example.net', 'ns2.example.net'])
    await expect(value(dom, SV.ownedSince)).toHaveText('2025-06-01')

    const price = card(page, SV.sections.price)
    await expect(value(price, PR.amount)).toHaveText(SV.priceTerm('$12.50', PR.terms.monthly))
    await expect(value(price, SV.monthly)).toHaveText('$12.50')
    await expect(value(price, SV.yearly)).toHaveText('$150.00')
    await expect(value(price, D.expires)).toHaveText('2027-01-15')
    await expect(value(price, strings.servers.nextDue)).toHaveCount(0)
    await expect(value(price, PR.autoRenew)).toHaveText(SV.yes)
    await expect(value(price, PR.original)).toContainText(SV.priceTerm('$25.00', PR.terms.monthly))
    await expect(value(price, PR.original)).toContainText(PR.off(50))
    await expect(value(price, PR.original)).toContainText(PR.saves('$150.00', true))

    // Labels in name order, case-insensitively.
    await expect(card(page, SV.labels).getByRole('listitem')).toHaveText([`Alpha-${id}`, `zeta-${id}`])
    await expect(card(page, SV.ips).getByRole('listitem')).toHaveText(['203.0.113.4', '2001:db8::1'])
    const shown = card(page, SV.notes).getByText('not bold', { exact: false })
    expect(await shown.innerText()).toBe(notes)
    await expect(card(page, SV.notes).locator('b')).toHaveCount(0)
  })

  test('marks an inactive domain, unset fields and a price without a rate', async ({ page }) => {
    await openList(page)
    const domain = await seedDomain(page, { active: false, currency: 'CHF' })
    await page.goto(`/domains/${domain.id}`)
    await expect(main(page).getByRole('heading', { level: 1, name: domain.name })).toBeVisible()
    await expect(main(page).getByText(SV.inactive, { exact: true })).toBeVisible()
    const dom = card(page, D.sections.domain)
    await expect(value(dom, D.nameservers)).toHaveText(SV.notSet)
    await expect(value(dom, SV.ownedSince)).toHaveText(SV.notSet)
    const price = card(page, SV.sections.price)
    await expect(value(price, SV.monthly)).toHaveText(SV.notConverted)
    await expect(value(price, SV.yearly)).toHaveText(SV.notConverted)
    await expect(value(price, D.expires)).toHaveText(SV.notSet)
  })

  test('delete asks first: Cancel keeps the domain, Delete removes it and returns to the list', async ({ page }) => {
    await openList(page)
    const domain = await seedDomain(page)
    const name = domain.name
    await page.reload()
    await page.waitForLoadState('networkidle')
    await main(page).getByRole('link', { name, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/domains/${domain.id}$`))
    await page.waitForLoadState('networkidle')

    const del = main(page).getByRole('button', { name: SV.delete, exact: true })
    await del.click()
    const dialog = page.getByRole('alertdialog', { name: D.deleteTitle(name) })
    await expect(dialog).toBeVisible()
    await settled(page)
    await expectNoSeriousAxeViolations(page)
    await dialog.getByRole('button', { name: SV.cancel }).click()
    await expect(dialog).toBeHidden()
    await expect(del).toBeFocused()
    expect((await page.request.get(`/api/domains/${domain.id}`)).status()).toBe(200)

    await del.click()
    await page.getByRole('alertdialog').getByRole('button', { name: SV.delete, exact: true }).click()
    await expect(page).toHaveURL(/\/domains$/)
    await expect(main(page).getByRole('heading', { level: 1, name: strings.nav.domains })).toBeVisible()
    await expect(main(page).getByRole('link', { name, exact: true })).toHaveCount(0)
    expect((await page.request.get(`/api/domains/${domain.id}`)).status()).toBe(404)
    await page.waitForLoadState('networkidle')
  })

  test('the list shows a row from md: name, registrar, price, expiry, flags; the row links to the detail page', async ({
    page,
  }) => {
    await openList(page)
    const domain = await seedDomain(page, { active: false, next_due_date: '2027-08-09' })
    await page.reload()
    await page.waitForLoadState('networkidle')
    await expect(main(page).getByRole('columnheader')).toHaveText([
      D.name,
      D.registrar,
      PR.amount,
      D.expires,
      SV.flags,
    ])
    const row = main(page).getByRole('row').filter({ has: page.getByRole('link', { name: domain.name, exact: true }) })
    await expect(row.getByRole('cell')).toHaveText([
      domain.name,
      (domain.registrar as { name: string }).name,
      SV.priceTerm('$12.00', PR.terms.annual),
      '2027-08-09',
      SV.inactive,
    ])
    await row.getByRole('link', { name: domain.name }).click()
    await expect(main(page).getByRole('heading', { level: 1, name: domain.name })).toBeVisible()
    await main(page).getByRole('link', { name: SV.editAction }).click()
    await expect(page).toHaveURL(new RegExp(`/domains/${domain.id}/edit$`))
    await page.waitForLoadState('networkidle')
  })

  test('at 768 px price and expiry show in full; a cut name has its full text as a title', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 })
    await openList(page)
    const domain = await seedDomain(page, {
      name: `${'d'.repeat(50)}-${uid()}.example`,
      price_cents: 123456,
      term: 'triennial',
      next_due_date: '2027-08-09',
    })
    await page.reload()
    await page.waitForLoadState('networkidle')
    const link = page.getByRole('link', { name: domain.name, exact: true })
    const cells = main(page).getByRole('row').filter({ has: link }).getByRole('cell')
    await expect(cells.nth(2)).toHaveText(SV.priceTerm('$1,234.56', PR.terms.triennial))
    await expect(cells.nth(3)).toHaveText('2027-08-09')
    for (const i of [2, 3]) {
      expect(await cells.nth(i).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    await expect(link).toHaveAttribute('title', domain.name)
    await expectNoHorizontalOverflow(page)
  })

  test('below md the list shows cards that link to the detail page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await openList(page)
    const domain = await seedDomain(page, { active: false, next_due_date: '2027-08-09' })
    await page.reload()
    await page.waitForLoadState('networkidle')
    await expect(main(page).getByRole('table')).toBeHidden()
    const item = main(page).getByRole('link', { name: new RegExp(`^${domain.name.replace(/\./g, '\\.')}\\b`) })
    await expect(item).toContainText((domain.registrar as { name: string }).name)
    await expect(item).toContainText(SV.priceTerm('$12.00', PR.terms.annual))
    await expect(item).toContainText(D.expiresOn('2027-08-09'))
    await expect(item).toContainText(SV.inactive)
    await item.click()
    await expect(main(page).getByRole('heading', { level: 1, name: domain.name })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })

  test.describe('an unknown id', () => {
    test.use({ allowedConsoleErrors: [{ text: failedResource('404'), path: /^\/api\/domains\/\d+$/ }] })

    for (const path of ['/domains/999999999', '/domains/abc', '/domains/999999999/edit']) {
      test(`${path} shows the not-found page`, async ({ page }) => {
        await page.goto(path)
        await expect(main(page).getByRole('heading', { level: 1, name: strings.notFound.title })).toBeVisible()
      })
    }
  })
})
