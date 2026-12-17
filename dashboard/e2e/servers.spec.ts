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

const S = strings.servers
const P = strings.picker
const uid = () => Math.random().toString(36).slice(2, 8)
const main = (page: Page) => page.locator('main#main')
const options = (page: Page) => page.getByRole('listbox').getByRole('option')

async function openNew(page: Page) {
  await page.goto('/servers/new')
  await expect(main(page).getByRole('heading', { level: 1, name: S.new })).toBeVisible()
}

/** Creates a catalog entry through the API with the page's session; call after the page has loaded. */
async function seed(page: Page, kind: string, name: string): Promise<{ id: number; name: string }> {
  const session = await (await page.request.get('/api/auth/session')).json()
  const res = await page.request.post(`/api/catalogs/${kind}`, {
    data: { name },
    headers: { 'X-CSRF-Token': session.csrf_token, Origin: new URL(page.url()).origin },
  })
  expect(res.status(), await res.text()).toBe(201)
  return res.json()
}

async function catalogNames(page: Page, kind: string): Promise<string[]> {
  const res = await page.request.get(`/api/catalogs/${kind}`)
  return ((await res.json()) as { name: string }[]).map((e) => e.name)
}

test('the servers page links to the new-server page', async ({ page }) => {
  await page.goto('/servers')
  await main(page).getByRole('link', { name: S.new }).click()
  await expect(page).toHaveURL(/\/servers\/new$/)
  await expect(main(page).getByRole('heading', { level: 1, name: S.new })).toBeVisible()
  await expect(main(page).getByRole('heading', { level: 2, name: S.sections.server })).toBeVisible()
  await expect(main(page).getByLabel(S.hostname, { exact: true })).toBeVisible()
})

test.describe('desktop', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
  })
  /** The picker's button: named by its label, then the current choice. */
  const picker = (page: Page, label: string) => main(page).getByRole('combobox', { name: new RegExp(`^${label}\\b`) })
  const search = (page: Page, label: string) => page.getByRole('combobox', { name: P.search(label), exact: true })

  test('create-in-place selects the new entry and stores it once', async ({ page }) => {
    const name = `Prov-${uid()}`
    await openNew(page)
    const provider = picker(page, S.provider)
    await expect(provider).toContainText(P.choose)
    await provider.click()
    await expect(search(page, S.provider)).toBeFocused()
    await search(page, S.provider).fill(name)
    await expect(options(page)).toHaveText([P.create(name)])
    await options(page).first().click()
    await expect(provider).toContainText(name)
    await expect(provider).toBeFocused()
    await expect(main(page).getByRole('status').filter({ hasText: P.created(name) })).toBeVisible()
    await expect.poll(() => catalogNames(page, 'providers')).toContain(name)

    // The new entry is now an ordinary option; typing it in another case offers no create.
    await provider.click()
    await search(page, S.provider).fill(name.toUpperCase())
    await expect(options(page)).toHaveText([name])
  })

  test('typing filters case-insensitively; Create is offered unless the exact name exists', async ({ page }) => {
    const id = uid()
    const [a, b] = [`Frankfurt-${id}`, `Falkenstein-${id}`]
    await openNew(page)
    await seed(page, 'locations', a)
    await seed(page, 'locations', b)
    await page.reload()
    const location = picker(page, S.location)
    await location.click()
    const box = search(page, S.location)

    await box.fill(id.toUpperCase())
    await expect(options(page)).toHaveText([b, a, P.create(id.toUpperCase())])
    await box.fill(`FRANKFURT-${id.toUpperCase()}`)
    await expect(options(page)).toHaveText([a])
    await box.fill(`Nowhere-${id}`)
    await expect(options(page)).toHaveText([P.create(`Nowhere-${id}`)])
    await options(page).first().click()
    await expect(location).toContainText(`Nowhere-${id}`)
  })

  test('multi-select adds and removes labels, creating one in place', async ({ page }) => {
    const id = uid()
    const [seeded, fresh] = [`prod-${id}`, `backup-${id}`]
    await openNew(page)
    await seed(page, 'labels', seeded)
    await page.reload()
    const labels = picker(page, S.labels)
    await expect(labels).toContainText(P.none)
    await labels.click()
    const box = search(page, S.labels)

    await box.fill(`PROD-${id}`)
    await options(page).filter({ hasText: seeded }).click()
    await box.fill(fresh)
    await expect(options(page)).toHaveText([P.create(fresh)])
    await options(page).first().click()
    await expect.poll(() => catalogNames(page, 'labels')).toContain(fresh)
    // Several picks in one go: the popup stays open.
    await expect(box).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(labels).toContainText(`${seeded}, ${fresh}`)

    await labels.click()
    await box.fill(seeded)
    await expect(options(page).filter({ hasText: seeded })).toHaveAttribute('aria-selected', 'true')
    await options(page).filter({ hasText: seeded }).click()
    await page.keyboard.press('Escape')
    await expect(labels).toContainText(fresh)
    await expect(labels).not.toContainText(seeded)
  })

  test('works with the keyboard only', async ({ page }) => {
    const id = uid()
    const existing = `Hetzner-${id}`
    const created = `Vultr-${id}`
    const label = `edge-${id}`
    await openNew(page)
    await seed(page, 'providers', existing)
    await page.reload()

    await main(page).getByLabel(S.hostname, { exact: true }).focus()
    await page.keyboard.type('web-1')
    await page.keyboard.press('Tab')
    const provider = picker(page, S.provider)
    await expect(provider).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(search(page, S.provider)).toBeFocused()
    await page.keyboard.type(`hetzner-${id}`)
    await expect(options(page)).toHaveText([existing])
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(provider).toContainText(existing)
    await expect(provider).toBeFocused()

    await page.keyboard.press('Tab')
    const location = picker(page, S.location)
    await expect(location).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(search(page, S.location)).toBeFocused()
    await page.keyboard.type(created)
    await expect(options(page)).toHaveText([P.create(created)])
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(location).toContainText(created)
    await expect(location).toBeFocused()

    // Escape closes without choosing.
    await page.keyboard.press('Tab')
    const os = picker(page, S.os)
    await expect(os).toBeFocused()
    await page.keyboard.press('Enter')
    // The popup, not its list: the list is empty while no OS entry exists yet.
    const osPopup = page.getByRole('dialog', { name: S.os })
    await expect(osPopup).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(osPopup).toBeHidden()
    await expect(os).toBeFocused()
    await expect(os).toContainText(P.choose)

    // The Price section sits between OS and Labels.
    await main(page).getByRole('button', { name: strings.price.addOriginal }).focus()
    await page.keyboard.press('Tab')
    const labels = picker(page, S.labels)
    await expect(labels).toBeFocused()
    for (const expected of [label, P.none]) {
      await page.keyboard.press('Enter')
      await expect(search(page, S.labels)).toBeFocused()
      await page.keyboard.type(label)
      await expect(options(page)).toHaveCount(1)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Escape')
      await expect(labels).toBeFocused()
      await expect(labels).toContainText(expected)
    }
  })

  test.describe('a refused create', () => {
    // The core answers 422 for a 65-character name, which the browser logs as a failed resource.
    test.use({ allowedConsoleErrors: [{ text: failedResource('422'), path: '/api/catalogs/providers' }] })

    test('says why and keeps the choice empty', async ({ page }) => {
      const name = `${'x'.repeat(59)}-${uid()}`
      await openNew(page)
      const provider = picker(page, S.provider)
      await provider.click()
      await search(page, S.provider).fill(name)
      await options(page).first().click()
      await expect(
        main(page).getByRole('status').filter({ hasText: P.createRefused(name, 'must be at most 64 characters') }),
      ).toBeVisible()
      await expect(provider).toContainText(P.choose)
      expect(await catalogNames(page, 'providers')).not.toContain(name)
    })
  })

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the open popup is axe clean in ${colorScheme}, with no overflow and 44 px options`, async ({ page }) => {
      await page.emulateMedia({ colorScheme })
      await openNew(page)
      await seed(page, 'os', `Debian 13 ${uid()}`)
      await page.reload()
      await picker(page, S.os).click()
      await expect(options(page).first()).toBeVisible()
      await settled(page)
      for (const h of await options(page).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) {
        expect(h).toBeGreaterThanOrEqual(44)
      }
      await expectNoHorizontalOverflow(page)
      await expectNoSeriousAxeViolations(page)
    })
  }
})

for (const width of [320, 390]) {
  test.describe(`phone ${width}px`, () => {
    const height = 700
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height })
    })
    const trigger = (page: Page, label: string) =>
      main(page).getByRole('button', { name: new RegExp(`^${label}\\b`) })

    test('a single picker opens a full-height sheet, selects, creates, and returns focus', async ({ page }) => {
      const id = uid()
      const existing = `Contabo-${id}`
      // 64 characters, unbroken: the button wraps it at 320 px.
      const created = `Netcup${'x'.repeat(51)}-${id}`
      await openNew(page)
      await seed(page, 'providers', existing)
      await page.reload()

      const provider = trigger(page, S.provider)
      await expect(provider).toContainText(P.choose)
      await provider.click()
      const sheet = page.getByRole('dialog', { name: S.provider })
      await expect(sheet).toBeVisible()
      await settled(page)
      const box = (await sheet.boundingBox())!
      expect(Math.round(box.x)).toBe(0)
      expect(Math.round(box.y)).toBe(0)
      expect(Math.round(box.width)).toBe(width)
      expect(Math.round(box.height)).toBe(height)

      const search = sheet.getByRole('combobox')
      await expect(search).toBeFocused()
      await expectNoHorizontalOverflow(page)
      await expectNoSeriousAxeViolations(page)
      await search.fill(`contabo-${id}`)
      await expect(options(page)).toHaveText([existing])
      for (const h of await options(page).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) {
        expect(h).toBeGreaterThanOrEqual(44)
      }
      await options(page).first().click()
      await expect(sheet).toBeHidden()
      await expect(provider).toBeFocused()
      await expect(provider).toContainText(existing)

      // Create in place from the sheet.
      await provider.click()
      await page.getByRole('dialog', { name: S.provider }).getByRole('combobox').fill(created)
      await expect(options(page)).toHaveText([P.create(created)])
      await options(page).first().click()
      await expect(page.getByRole('dialog')).toBeHidden()
      await expect(provider).toContainText(created)
      await expect(provider).toBeFocused()
      await expect.poll(() => catalogNames(page, 'providers')).toContain(created)

      // Escape closes without changing the value and returns focus.
      await provider.press('Enter')
      await expect(page.getByRole('dialog', { name: S.provider })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toBeHidden()
      await expect(provider).toBeFocused()
      await expect(provider).toContainText(created)
      await expectNoHorizontalOverflow(page)
    })

    test('the labels sheet adds and removes several labels and closes with Done', async ({ page }) => {
      const id = uid()
      const [a, b] = [`dev-${id}`, `eu-${id}`]
      await openNew(page)
      await seed(page, 'labels', a)
      await page.reload()

      const labels = trigger(page, S.labels)
      await expect(labels).toContainText(P.none)
      await labels.click()
      const sheet = page.getByRole('dialog', { name: S.labels })
      await expect(sheet).toBeVisible()
      const search = sheet.getByRole('combobox')
      await search.fill(a)
      await options(page).filter({ hasText: a }).click()
      await search.fill(b)
      await options(page).first().click()
      await expect(sheet).toBeVisible()
      await expect.poll(() => catalogNames(page, 'labels')).toContain(b)

      await search.fill(a)
      await expect(options(page).filter({ hasText: a })).toHaveAttribute('aria-selected', 'true')
      await options(page).filter({ hasText: a }).click()
      await expect(options(page).filter({ hasText: a })).toHaveAttribute('aria-selected', 'false')

      await sheet.getByRole('button', { name: P.done }).click()
      await expect(sheet).toBeHidden()
      await expect(labels).toBeFocused()
      await expect(labels).toContainText(b)
      await expect(labels).not.toContainText(a)
      await expectNoHorizontalOverflow(page)
    })
  })
}
