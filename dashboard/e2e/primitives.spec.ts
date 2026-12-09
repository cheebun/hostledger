import type { Page } from '@playwright/test'
import { expect, expectNoHorizontalOverflow, test } from './fixtures'

// Temporary: exercises the coss ui primitives demo on `/` under the strict CSP. Task 4 removes the demo and this spec.

async function expectNoStyleElements(page: Page) {
  expect(await page.evaluate(() => document.querySelectorAll('style').length)).toBe(0)
}

for (const width of [360, 1440]) {
  test(`primitives at ${width}px open without inline styles`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    await expect(page.getByRole('alert')).toBeVisible()
    await expectNoHorizontalOverflow(page)

    await page.getByRole('button', { name: 'Open menu' }).click()
    await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible()
    await expectNoStyleElements(page)
    await expectNoHorizontalOverflow(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toBeHidden()

    await page.getByRole('button', { name: 'Open sheet' }).click()
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible()
    await expectNoStyleElements(page)
    await expectNoHorizontalOverflow(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
  })
}

test('served shell has no inline styles and links the built CSS from /assets/', async ({ request }) => {
  const res = await request.get('/')
  expect(res.ok()).toBe(true)
  const html = (await res.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  expect(html).not.toMatch(/<style\b/i)
  expect(html).not.toMatch(/<[a-z][^>]*\sstyle\s*=/i)

  const href = html.match(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/)?.[1]
  expect(href).toMatch(/^\/assets\/.+\.css$/)
  const css = await request.get(href!)
  expect(css.ok()).toBe(true)
  expect(css.headers()['content-type']).toContain('text/css')
})
