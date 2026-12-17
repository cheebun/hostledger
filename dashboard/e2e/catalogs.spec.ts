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

// Every test writes its own uniquely named entries, so they can share the core's database in parallel.
test.describe.configure({ mode: 'parallel' })

// Validation errors (empty name, rename collision) answer 422, which the browser logs as a failed resource.
test.use({ allowedConsoleErrors: [{ text: failedResource('422'), path: /^\/api\/catalogs\/[a-z]+(\/\d+)?$/ }] })

const C = strings.catalogs
const uid = () => Math.random().toString(36).slice(2, 8)
const main = (page: Page) => page.locator('main#main')
const addField = (page: Page) => main(page).getByLabel(C.name, { exact: true })
const status = (page: Page) => main(page).locator('p[role=status]')
const row = (page: Page, name: string) =>
  main(page).getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) })

async function open(page: Page, path: string, heading: string) {
  await page.goto(path)
  await expect(main(page).getByRole('heading', { level: 1, name: heading })).toBeVisible()
}

async function add(page: Page, name: string) {
  await addField(page).fill(name)
  await addField(page).press('Enter')
}

test('adds an entry; the same name in another case shows the existing one', async ({ page }) => {
  const name = `Hetzner-${uid()}`
  await open(page, '/catalogs/providers', strings.nav.providers)

  await addField(page).press('Enter')
  await expect(main(page).getByText('required')).toBeVisible()
  await expect(addField(page)).toHaveAttribute('aria-invalid', 'true')

  await add(page, name)
  await expect(status(page)).toHaveText(C.added(name))
  await expect(row(page, name)).toBeVisible()
  await expect(addField(page)).toHaveValue('')
  await expect(addField(page)).not.toHaveAttribute('aria-invalid')

  await add(page, `  ${name.toLowerCase()} `)
  await expect(status(page)).toHaveText(C.exists(name))
  await expect(row(page, name)).toHaveAttribute('data-highlighted', 'true')
  await expect(main(page).getByRole('listitem').filter({ hasText: new RegExp(name, 'i') })).toHaveCount(1)
})

test('an empty status line takes no space; a message still shows in it', async ({ page }) => {
  const name = `Contabo-${uid()}`
  await open(page, '/catalogs/providers', strings.nav.providers)
  await add(page, name)
  await expect(status(page)).toHaveText(C.added(name))
  await addField(page).fill('x')
  await expect(status(page)).toHaveText('')
  await expect(status(page)).toBeAttached()
  const form = await addField(page).locator('xpath=ancestor::form').boundingBox()
  const list = await main(page).getByRole('list').boundingBox()
  expect(list!.y - (form!.y + form!.height)).toBeLessThanOrEqual(24)

  await add(page, name.toLowerCase())
  await expect(status(page)).toHaveText(C.exists(name))
  await expect(status(page)).toBeVisible()
})

test('the "already exists" message and highlight clear when the add field changes or a rename starts', async ({
  page,
}) => {
  const [a, b] = [`Vultr-${uid()}`, `Linode-${uid()}`]
  await open(page, '/catalogs/providers', strings.nav.providers)
  await add(page, a)
  await expect(row(page, a)).toBeVisible()
  await add(page, b)
  await expect(row(page, b)).toBeVisible()

  const addExisting = async () => {
    await add(page, a)
    await expect(status(page)).toHaveText(C.exists(a))
    await expect(row(page, a)).toHaveAttribute('data-highlighted', 'true')
  }
  const expectCleared = async () => {
    await expect(status(page)).toHaveText('')
    await expect(row(page, a)).not.toHaveAttribute('data-highlighted')
  }

  await addExisting()
  await addField(page).fill(`${a}x`)
  await expectCleared()

  await addField(page).fill('')
  await addExisting()
  await main(page).getByRole('button', { name: C.renameLabel(b) }).click()
  await expectCleared()
})

test('renames inline; a taken name shows the error and Escape cancels', async ({ page }) => {
  const [a, b, renamed] = [`Falkenstein-${uid()}`, `Helsinki-${uid()}`, `Nuremberg-${uid()}`]
  await open(page, '/catalogs/locations', strings.nav.locations)
  await add(page, a)
  await expect(row(page, a)).toBeVisible()
  await add(page, b)
  await expect(row(page, b)).toBeVisible()

  const renameA = () => main(page).getByRole('button', { name: C.renameLabel(a) })
  await renameA().click()
  const input = main(page).getByLabel(C.newName(a))
  await expect(input).toBeFocused()
  await expect(input).toHaveValue(a)
  await input.fill(b.toUpperCase())
  await input.press('Enter')
  // The rename field replaced the row's name, so look in the whole page.
  await expect(main(page).getByText(C.exists(b), { exact: true })).toBeVisible()
  await expect(input).toHaveAttribute('aria-invalid', 'true')

  await input.press('Escape')
  await expect(input).toBeHidden()
  await expect(renameA()).toBeFocused()
  await expect(row(page, a)).toBeVisible()

  await renameA().click()
  await input.fill(renamed)
  await input.press('Enter')
  await expect(status(page)).toHaveText(C.renamed(renamed))
  await expect(row(page, renamed)).toBeVisible()
  await expect(row(page, a)).toHaveCount(0)
  await expect(main(page).getByRole('button', { name: C.renameLabel(renamed) })).toBeFocused()
})

test('deletes an entry only after confirmation', async ({ page }) => {
  const name = `prod-${uid()}`
  await open(page, '/catalogs/labels', strings.nav.labels)
  await add(page, name)
  const deleteButton = row(page, name).getByRole('button', { name: C.deleteLabel(name) })
  const dialog = page.getByRole('alertdialog', { name: C.deleteTitle(name) })

  await deleteButton.click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: C.cancel }).click()
  await expect(dialog).toBeHidden()
  await expect(deleteButton).toBeFocused()
  await expect(row(page, name)).toBeVisible()

  await deleteButton.click()
  await dialog.getByRole('button', { name: C.delete, exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(row(page, name)).toHaveCount(0)
  await expect(status(page)).toHaveText(C.deleted(name))
  await expect(addField(page)).toBeFocused()
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the delete dialog is axe clean in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    const name = `axe-${uid()}`
    await open(page, '/catalogs/labels', strings.nav.labels)
    if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    await add(page, name)
    await row(page, name).getByRole('button', { name: C.deleteLabel(name) }).click()
    await expect(page.getByRole('alertdialog', { name: C.deleteTitle(name) })).toBeVisible()
    await settled(page)
    await expectNoSeriousAxeViolations(page)
  })
}

test('the sidebar count shows the fresh server count after add and after delete', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/catalogs/os', strings.nav.os)
  const count = page
    .getByRole('complementary')
    .getByRole('link', { name: new RegExp(`^${strings.nav.os}\\b`) })
    .locator('[data-slot=nav-count]')
  await expect(count).toHaveText(/^\d+$/)
  // Other tests change the same table at the same time, so compare with the refetch the mutation triggers.
  const countsRefetch = () =>
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/catalogs' && r.request().method() === 'GET')

  const name = `Debian-${uid()}`
  let refetch = countsRefetch()
  await add(page, name)
  const afterAdd: number = (await (await refetch).json()).os
  expect(afterAdd).toBeGreaterThanOrEqual(1)
  await expect(count).toHaveText(String(afterAdd))

  refetch = countsRefetch()
  await row(page, name).getByRole('button', { name: C.deleteLabel(name) }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: C.delete, exact: true }).click()
  const afterDelete: number = (await (await refetch).json()).os
  await expect(count).toHaveText(String(afterDelete))
})

test.describe('an entry in use', () => {
  // The mocked DELETE answers 409, which the browser logs as a failed resource.
  test.use({ allowedConsoleErrors: [{ text: failedResource('409'), path: '/api/catalogs/providers/999002' }] })

  test('has its delete disabled with the reason as text; a refused delete says how many use it', async ({ page }) => {
    const [used, free] = [`Used-${uid()}`, `Free-${uid()}`]
    await page.route('**/api/catalogs/providers', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: [
              { id: 999001, name: used, used: 2 },
              { id: 999002, name: free, used: 0 },
            ],
          })
        : route.fallback(),
    )
    await page.route('**/api/catalogs/providers/999002', (route) =>
      route.fulfill({ status: 409, json: { error: 'in use', used: 3 } }),
    )
    await open(page, '/catalogs/providers', strings.nav.providers)

    const usedRow = row(page, used)
    await expect(usedRow.getByText(C.usedBy(2))).toBeVisible()
    await expect(usedRow.getByText(C.inUse)).toBeVisible()
    const usedDelete = usedRow.getByRole('button', { name: C.deleteLabel(used) })
    await expect(usedDelete).toBeDisabled()
    await expect(usedDelete).toHaveAccessibleDescription(C.inUse)
    await expect(row(page, free).getByText(C.inUse)).toHaveCount(0)

    await row(page, free).getByRole('button', { name: C.deleteLabel(free) }).click()
    const dialog = page.getByRole('alertdialog', { name: C.deleteTitle(free) })
    await dialog.getByRole('button', { name: C.delete, exact: true }).click()
    await expect(dialog.getByRole('alert')).toHaveText(C.inUseBy(3))
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: C.cancel }).click()
    await expect(row(page, free)).toBeVisible()
  })
})

test('an unknown kind shows the not-found page', async ({ page }) => {
  await open(page, '/catalogs/nope', strings.notFound.title)
  await expect(main(page).getByText('/catalogs/nope', { exact: true })).toBeVisible()
})

test('a 64-character unbroken name wraps at 320px, in the list, the rename field and the dialog', async ({ page }) => {
  const name = `W${'w'.repeat(57)}${uid()}`
  expect(name).toHaveLength(64)
  await page.setViewportSize({ width: 320, height: 800 })
  await open(page, '/catalogs/labels', strings.nav.labels)
  await add(page, name)
  await expect(row(page, name)).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await row(page, name).getByRole('button', { name: C.deleteLabel(name) }).click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('alertdialog')).toBeHidden()

  await main(page).getByRole('button', { name: C.renameLabel(name) }).click()
  await expect(main(page).getByLabel(C.newName(name))).toBeFocused()
  await expectNoHorizontalOverflow(page)
})

test('phone: the drawer reaches Labels through the Catalogs group and closes', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await open(page, '/', strings.nav.dashboard)
  await page.getByRole('button', { name: strings.frame.openNav }).click()
  const drawer = page.getByRole('dialog', { name: strings.app.name })
  await drawer
    .getByRole('list', { name: strings.nav.catalogs })
    .getByRole('link', { name: new RegExp(`^${strings.nav.labels}\\b`) })
    .click()
  await expect(page).toHaveURL(/\/catalogs\/labels$/)
  await expect(drawer).toBeHidden()
  await expect(main(page).getByRole('heading', { level: 1, name: strings.nav.labels })).toBeVisible()
  await expect(page.getByRole('banner')).toContainText(strings.nav.labels)
})
