import type { Locator, Page } from '@playwright/test'
import { strings } from '../src/strings'
import { expect, expectNoHorizontalOverflow, expectNoSeriousAxeViolations, settled, test } from './fixtures'

test.describe.configure({ mode: 'parallel' })

const S = strings.price
const section = (page: Page) =>
  page.locator('main#main section').filter({ has: page.getByRole('heading', { name: strings.servers.sections.price }) })
const select = (page: Page, label: string) => section(page).getByRole('combobox', { name: label, exact: true })
const options = (page: Page) => page.getByRole('listbox').getByRole('option')

async function openNew(page: Page) {
  await page.goto('/servers/new')
  await expect(section(page)).toBeVisible()
}

async function choose(page: Page, label: string, option: string) {
  await select(page, label).click()
  await page.getByRole('option', { name: option, exact: true }).click()
  await expect(select(page, label)).toContainText(option)
}

async function expectHeightAtLeast44(...targets: Locator[]) {
  for (const target of targets) {
    const box = (await target.boundingBox())!
    expect(box.height, await target.evaluate((e) => e.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44)
  }
}

for (const [width, height] of [
  [320, 700],
  [390, 844],
  [1440, 900],
]) {
  test(`the price section fits ${width}px with 44 px targets and open selects axe clean`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openNew(page)
    const amount = section(page).getByLabel(S.amount, { exact: true })
    await expect(amount).toHaveAttribute('inputmode', 'decimal')
    await expectHeightAtLeast44(
      amount,
      select(page, S.currency),
      select(page, S.term),
      section(page).getByRole('switch', { name: S.autoRenew }),
      section(page).getByRole('button', { name: S.addOriginal }),
    )
    await expectNoHorizontalOverflow(page)
    await expectNoSeriousAxeViolations(page)

    // The seven common currencies come first.
    await select(page, S.currency).click()
    await expect(options(page).first()).toBeVisible()
    await expect(options(page)).toHaveText(['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'CNY'])
    await settled(page)
    await expectHeightAtLeast44(...(await options(page).all()))
    await expectNoHorizontalOverflow(page)
    await expectNoSeriousAxeViolations(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox')).toBeHidden()

    await select(page, S.term).click()
    await expect(options(page)).toHaveText(Object.values(S.terms))
    await settled(page)
    await expectHeightAtLeast44(...(await options(page).all()))
    await expectNoHorizontalOverflow(page)
    await expectNoSeriousAxeViolations(page)
    await page.keyboard.press('Escape')

    // Expanded original price.
    await section(page).getByRole('button', { name: S.addOriginal }).click()
    await expectHeightAtLeast44(
      section(page).getByLabel(S.originalAmount, { exact: true }),
      select(page, S.originalCurrency),
      select(page, S.originalTerm),
      section(page).getByRole('button', { name: S.removeOriginal }),
    )
    await expectNoHorizontalOverflow(page)
    await expectNoSeriousAxeViolations(page)
  })
}

test('a currency and term are picked; auto-renew hides for one-time', async ({ page }) => {
  await openNew(page)
  const autoRenew = section(page).getByRole('switch', { name: S.autoRenew })
  await expect(select(page, S.currency)).toContainText('USD')
  await expect(select(page, S.term)).toContainText(S.terms.monthly)
  await expect(autoRenew).not.toBeChecked()
  await section(page).getByText(S.autoRenew, { exact: true }).click()
  await expect(autoRenew).toBeChecked()

  await choose(page, S.currency, 'EUR')
  await choose(page, S.term, S.terms.one_time)
  await expect(autoRenew).toHaveCount(0)
  await choose(page, S.term, S.terms.annual)
  await expect(autoRenew).toBeVisible()
  await expect(select(page, S.currency)).toContainText('EUR')
})

test('the amount explains a refused value once it is left', async ({ page }) => {
  await openNew(page)
  const amount = section(page).getByLabel(S.amount, { exact: true })
  const cases: [string, string | null][] = [
    ['12,50', S.amountErrors.format],
    ['-5', S.amountErrors.negative],
    ['12.505', S.amountErrors.decimals],
    ['1,234.56', null],
    ['12.5', null],
    ['', null],
  ]
  for (const [text, message] of cases) {
    await amount.fill(text)
    await amount.blur()
    if (message) {
      await expect(section(page).getByText(message)).toBeVisible()
      await expect(amount).toHaveAttribute('aria-invalid', 'true')
    } else {
      for (const m of Object.values(S.amountErrors)) await expect(section(page).getByText(m)).toHaveCount(0)
      await expect(amount).not.toHaveAttribute('aria-invalid', 'true')
    }
  }
})

test('the original price is collapsed until used, then all three parts or none', async ({ page }) => {
  await openNew(page)
  const add = section(page).getByRole('button', { name: S.addOriginal })
  const amount = section(page).getByLabel(S.originalAmount, { exact: true })
  const allOrNone = section(page).getByText(S.allOrNone)
  await expect(amount).toHaveCount(0)

  await add.click()
  await expect(amount).toBeFocused()
  await amount.fill('99')
  // Moving between the group's own parts, its select popups included, says nothing yet.
  await choose(page, S.originalCurrency, 'GBP')
  await select(page, S.originalTerm).focus()
  await expect(allOrNone).toHaveCount(0)

  // Leaving the group with the term still empty.
  await page.getByLabel(strings.servers.hostname, { exact: true }).focus()
  await expect(allOrNone).toBeVisible()
  await expect(select(page, S.originalTerm)).toHaveAttribute('aria-invalid', 'true')
  await expect(select(page, S.originalTerm)).toHaveAccessibleDescription(S.allOrNone)
  await expect(select(page, S.originalCurrency)).not.toHaveAttribute('aria-invalid', 'true')
  await expect(amount).not.toHaveAttribute('aria-invalid', 'true')
  await choose(page, S.originalTerm, S.terms.annual)
  await expect(allOrNone).toHaveCount(0)
  await expect(select(page, S.originalTerm)).not.toHaveAttribute('aria-invalid', 'true')

  // Emptying one part again brings the message back; Remove clears all and collapses.
  await amount.fill('')
  await page.getByLabel(strings.servers.hostname, { exact: true }).focus()
  await expect(allOrNone).toBeVisible()
  await expect(amount).toHaveAttribute('aria-invalid', 'true')
  await section(page).getByRole('button', { name: S.removeOriginal }).click()
  await expect(amount).toHaveCount(0)
  await expect(allOrNone).toHaveCount(0)
  await expect(add).toBeFocused()

  // Opened again, it starts empty.
  await add.click()
  await expect(amount).toHaveValue('')
  await expect(select(page, S.originalCurrency)).toContainText(S.choose)
  await expect(select(page, S.originalTerm)).toContainText(S.choose)
})
