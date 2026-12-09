import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

declare global {
  interface Window {
    __atDomContentLoaded?: { className: string; accent: string | undefined }
  }
}

const html = (page: Page) => page.locator('html')

async function recordThemeAtDomContentLoaded(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const root = document.documentElement
      window.__atDomContentLoaded = { className: root.className, accent: root.dataset.accent }
    })
  })
}

test('dark + rose chosen in the menu persist and apply before first paint', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await page.getByRole('button', { name: 'Theme' }).click()
  await page.getByRole('menuitemradio', { name: 'Dark' }).click()
  await page.getByRole('menuitemradio', { name: 'Rose' }).click()
  await expect(page.getByRole('menuitemradio', { name: 'Rose' })).toHaveAttribute('aria-checked', 'true')
  await expect(html(page)).toHaveClass(/(^|\s)dark(\s|$)/)
  await expect(html(page)).toHaveAttribute('data-accent', 'rose')

  // With the app bundles stubbed out, only theme-init.js can have set these, and it ran before <body> was parsed.
  await recordThemeAtDomContentLoaded(page)
  await page.route('**/assets/*.js', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
  )
  await page.reload()
  const atDcl = await page.evaluate(() => window.__atDomContentLoaded)
  expect(atDcl?.className.split(/\s+/)).toContain('dark')
  expect(atDcl?.accent).toBe('rose')

  // And with the real app, the choice survives the reload.
  await page.unrouteAll()
  await page.reload()
  await page.getByRole('button', { name: 'Theme' }).click()
  await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true')
  await expect(html(page)).toHaveClass(/(^|\s)dark(\s|$)/)
  await expect(html(page)).toHaveAttribute('data-accent', 'rose')
})

test('system mode follows prefers-color-scheme live', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Theme' })).toBeVisible()
  await expect(html(page)).toHaveClass(/(^|\s)dark(\s|$)/)
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(html(page)).not.toHaveClass(/(^|\s)dark(\s|$)/)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(html(page)).toHaveClass(/(^|\s)dark(\s|$)/)

  // An explicit mode stops following the OS.
  await page.getByRole('button', { name: 'Theme' }).click()
  await page.getByRole('menuitemradio', { name: 'Light' }).click()
  await expect(html(page)).not.toHaveClass(/(^|\s)dark(\s|$)/)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(html(page)).not.toHaveClass(/(^|\s)dark(\s|$)/)
})

for (const [name, value] of [
  ['not JSON', '{not json'],
  ['wrong shape', JSON.stringify({ state: { mode: 'purple', accent: 42 }, version: 9 })],
]) {
  test(`corrupt stored preferences (${name}) fall back to defaults without errors`, async ({ page }) => {
    await page.addInitScript((v) => localStorage.setItem('hostledger:prefs', v), value)
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto('/')
    await page.getByRole('button', { name: 'Theme' }).click()
    await expect(page.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('menuitemradio', { name: 'Neutral' })).toHaveAttribute('aria-checked', 'true')
    await expect(html(page)).not.toHaveClass(/(^|\s)dark(\s|$)/)
    await expect(html(page)).toHaveAttribute('data-accent', 'neutral')
  })
}

test('theme-init.js is an external blocking script in <head>, served by the core', async ({ request }) => {
  const shell = await (await request.get('/')).text()
  expect(shell).toMatch(/<head>.*<script src="\/theme-init\.js"><\/script>.*<\/head>/s)
  const res = await request.get('/theme-init.js')
  expect(res.ok()).toBe(true)
  expect(res.headers()['content-type']).toContain('javascript')
  expect(await res.text()).toContain('hostledger:prefs')
})

test('theme trigger is at least 44 x 44 px', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/')
  const box = await page.getByRole('button', { name: 'Theme' }).boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
})
