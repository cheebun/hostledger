import { expect, expectNoHorizontalOverflow, test } from './fixtures'

for (const width of [320, 1440]) {
  test(`home at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    await expect(page).toHaveTitle('hostledger')
    await expect(page.getByRole('heading', { name: 'hostledger' })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })
}
