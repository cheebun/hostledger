import type { Page } from '@playwright/test'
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

const M = strings.misc
const SV = strings.service
const P = strings.picker
const PR = strings.price
const uid = () => Math.random().toString(36).slice(2, 8)
const main = (page: Page) => page.locator('main#main')
const field = (page: Page, label: string) => main(page).getByLabel(label, { exact: true })
const picker = (page: Page, label: string) => main(page).getByRole('combobox', { name: new RegExp(`^${label}\\b`) })
const search = (page: Page, label: string) => page.getByRole('combobox', { name: P.search(label), exact: true })
const options = (page: Page) => page.getByRole('option')
// By role: the Price section is labelled "Price" too.
const amount = (page: Page) => main(page).getByRole('textbox', { name: PR.amount, exact: true })

/** Opens the new-service form and waits for its requests: a reload or navigation that cuts one off is a page error on
 * WebKit. */
async function openNew(page: Page) {
  await page.goto('/services/new')
  await expect(main(page).getByRole('heading', { level: 1, name: M.new })).toBeVisible()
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

/** Creates a misc service through the API; `body` adds or overrides fields. */
async function seedMisc(page: Page, body: Record<string, unknown> = {}): Promise<Saved> {
  const res = await page.request.post('/api/misc', {
    data: { name: `Seed ${uid()}`, price_cents: 500, currency: 'EUR', term: 'monthly', ...body },
    headers: await writeHeaders(page),
  })
  expect(res.status(), await res.text()).toBe(201)
  return res.json()
}

async function readMisc(page: Page, id: number): Promise<Saved> {
  const res = await page.request.get(`/api/misc/${id}`)
  expect(res.status()).toBe(200)
  return res.json()
}

const savedId = (page: Page) => Number(new URL(page.url()).pathname.split('/').at(-1))

/** Picks `name` in a picker; `create` picks the `Create "<name>"` option. Closes a multi picker afterwards. */
async function pick(page: Page, label: string, name: string, create = false) {
  await picker(page, label).click()
  await search(page, label).fill(name)
  await page.getByRole('option', { name: create ? P.create(name) : name, exact: true }).click()
  if (label === SV.labels) await page.keyboard.press('Escape')
  await expect(picker(page, label)).toContainText(name)
}

/** Visible interactive elements in the page body smaller than 44 × 44, described by tag, name and size. */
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

test.describe('the service form', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  test('the services page links to the form: No provider, Next due, Monthly, no Promo / Flash / Keep', async ({
    page,
  }) => {
    await page.goto('/services')
    await page.waitForLoadState('networkidle')
    await main(page).getByRole('link', { name: M.new }).click()
    await expect(page).toHaveURL(/\/services\/new$/)
    await expect(main(page).getByRole('heading', { level: 1, name: M.new })).toBeVisible()
    await page.waitForLoadState('networkidle')
    for (const section of [M.sections.service, SV.sections.price, M.sections.status, SV.sections.more]) {
      await expect(main(page).getByRole('heading', { level: 2, name: section })).toBeVisible()
    }
    await expect(picker(page, M.provider)).toContainText(M.noProvider)
    await expect(field(page, M.nextDue)).toHaveAttribute('type', 'date')
    await expect(main(page).getByRole('combobox', { name: PR.term, exact: true })).toContainText(PR.terms.monthly)
    await expect(main(page).getByRole('switch', { name: SV.active, exact: true })).toBeChecked()
    for (const absent of [strings.servers.promo, strings.servers.flash, strings.servers.keep]) {
      await expect(main(page).getByRole('switch', { name: absent })).toHaveCount(0)
    }
    await expect(main(page).getByRole('button', { name: strings.servers.changeInitial })).toHaveCount(0)

    // An empty Save names the required fields (not the provider), focuses Name and sends nothing.
    const posts: string[] = []
    page.on('request', (r) => r.method() === 'POST' && posts.push(r.url()))
    await main(page).getByRole('button', { name: SV.save }).click()
    await expect(field(page, SV.name)).toBeFocused()
    await expect(field(page, SV.name)).toHaveAccessibleDescription(M.errors.required.name)
    await expect(amount(page)).toHaveAccessibleDescription(PR.amountErrors.required)
    await expect(main(page).locator('[aria-invalid="true"]')).toHaveCount(2)
    expect(posts).toEqual([])

    await main(page).getByRole('button', { name: SV.cancel }).click()
    await expect(page).toHaveURL(/\/services$/)
  })

  test('creates a service with a provider and a label created in place, in one request', async ({ page }) => {
    const id = uid()
    await openNew(page)
    await field(page, SV.name).fill(`Backup ${id}`)
    await pick(page, M.provider, `Prov-${id}`, true)
    await amount(page).fill('4.50')
    await field(page, M.nextDue).fill('2027-02-01')
    await field(page, SV.ownedSince).fill('2024-02-01')
    await pick(page, SV.labels, `backup-${id}`, true)
    await field(page, SV.ipInput).fill('203.0.113.21')
    await field(page, SV.ipInput).press('Enter')
    await field(page, SV.notes).fill('weekly')

    const posts: string[] = []
    page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/api/misc') && posts.push(r.url()))
    await main(page).getByRole('button', { name: SV.save }).click()
    await expect(page).toHaveURL(/\/services\/\d+$/)
    await expect(main(page).getByRole('heading', { level: 1, name: `Backup ${id}` })).toBeVisible()
    expect(posts).toHaveLength(1)
    expect(await readMisc(page, savedId(page))).toMatchObject({
      name: `Backup ${id}`,
      provider: { name: `Prov-${id}` },
      price_cents: 450,
      currency: 'USD',
      term: 'monthly',
      next_due_date: '2027-02-01',
      active: true,
      owned_since: '2024-02-01',
      labels: [{ name: `backup-${id}` }],
      ips: ['203.0.113.21'],
      notes: 'weekly',
    })
  })

  test('edit switches the provider to "No provider" with the keyboard and saves it', async ({ page }) => {
    await page.goto('/services')
    await page.waitForLoadState('networkidle')
    const provider = await seed(page, 'providers', `Prov-${uid()}`)
    const misc = await seedMisc(page, { provider_id: provider.id })
    await page.goto(`/services/${misc.id}/edit`)
    await expect(main(page).getByRole('heading', { level: 1, name: M.edit })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(field(page, SV.name)).toHaveValue(misc.name)
    const trigger = picker(page, M.provider)
    await expect(trigger).toContainText(provider.name)

    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(search(page, M.provider)).toBeFocused()
    await search(page, M.provider).fill('')
    await expect(options(page).first()).toHaveText(M.noProvider)
    // Found by typing, like an entry; its full name offers no create option.
    await page.keyboard.type('no provider')
    await expect(options(page)).toHaveText([M.noProvider])
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(trigger).toContainText(M.noProvider)
    await expect(trigger).toBeFocused()

    // Chosen again, it stays "No provider" and is marked as the current option.
    await page.keyboard.press('Enter')
    await search(page, M.provider).fill('')
    await expect(page.getByRole('option', { name: M.noProvider })).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Escape')
    await expect(trigger).toContainText(M.noProvider)

    await main(page).getByRole('button', { name: SV.save }).click()
    await expect(page).toHaveURL(new RegExp(`/services/${misc.id}$`))
    expect(await readMisc(page, misc.id)).toMatchObject({ name: misc.name, provider: null })
  })

  test.describe('a name over 255 characters', () => {
    test.use({ allowedConsoleErrors: [{ text: failedResource('422'), path: '/api/misc' }] })

    test("gets the core's 422 under Name, with focus", async ({ page }) => {
      await openNew(page)
      await field(page, SV.name).fill('n'.repeat(256))
      await amount(page).fill('1')
      await main(page).getByRole('button', { name: SV.save }).click()
      await expect(field(page, SV.name)).toBeFocused()
      await expect(field(page, SV.name)).toHaveAttribute('aria-invalid', 'true')
      await expect(field(page, SV.name)).toHaveAccessibleDescription(SV.errors.core['must be at most 255 characters'])
      await expect(page).toHaveURL(/\/services\/new$/)
      await expect(main(page).getByRole('alert')).toHaveCount(0)
    })
  })

  test('at 320 px: the provider sheet offers "No provider"; no overflow, 44 px targets, axe clean', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await page.goto('/services')
    await page.waitForLoadState('networkidle')
    const id = uid()
    const provider = await seed(page, 'providers', `${'p'.repeat(56)}-${id}`)
    const label = await seed(page, 'labels', `${'l'.repeat(56)}-${id}`)
    const misc = await seedMisc(page, {
      name: `${'s'.repeat(200)}-${id}`,
      provider_id: provider.id,
      labels: [label.id],
      ips: ['2001:db8:1234:5678:9abc:def0:1234:5678'],
      notes: 'n'.repeat(2000),
    })
    await page.goto(`/services/${misc.id}/edit`)
    await expect(main(page).getByRole('heading', { level: 1, name: M.edit })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expectNoHorizontalOverflow(page)
    expect(await smallTargets(page)).toEqual([])
    await expectNoSeriousAxeViolations(page)

    // Below md the picker's button opens a sheet instead of a popup.
    const trigger = main(page).getByRole('button', { name: new RegExp(`^${M.provider}\\b`) })
    await trigger.click()
    const sheet = page.getByRole('dialog', { name: M.provider })
    await expect(sheet).toBeVisible()
    await sheet.getByRole('combobox').fill('')
    const none = sheet.getByRole('option', { name: M.noProvider })
    await expect(options(page).first()).toHaveText(M.noProvider)
    expect((await none.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await none.click()
    await expect(sheet).toBeHidden()
    await expect(trigger).toContainText(M.noProvider)

    await main(page).getByRole('button', { name: SV.save }).click()
    await expect(page).toHaveURL(new RegExp(`/services/${misc.id}$`))
    // The detail page has rendered (its route chunk loaded) before the next navigation, or WebKit aborts the import.
    await expect(main(page).getByRole('heading', { level: 1, name: misc.name })).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(await readMisc(page, misc.id)).toMatchObject({ provider: null })

    await openNew(page)
    await main(page).getByRole('button', { name: SV.save }).click()
    await expectNoHorizontalOverflow(page)
    expect(await smallTargets(page)).toEqual([])
    await expectNoSeriousAxeViolations(page)
  })
})
