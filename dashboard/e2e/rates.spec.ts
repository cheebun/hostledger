import type { Locator, Page, Route } from '@playwright/test'
import { strings } from '../src/strings'
import { expect, expectNoHorizontalOverflow, failedResource, test } from './fixtures'

// Only reads, a refresh the e2e core refuses (fetching disabled) and per-page mocks: safe in parallel.
test.describe.configure({ mode: 'parallel' })

// Refused refreshes (409 disabled, 429 throttled) are logged by the browser as failed resources.
test.use({ allowedConsoleErrors: [{ text: failedResource('4(09|29)'), path: '/api/rates/refresh' }] })

const R = strings.rates
const card = (page: Page) => page.locator('main#main').getByRole('region', { name: R.title })
const refreshButton = (page: Page) => card(page).getByRole('button', { name: R.refresh })
const status = (page: Page) => card(page).locator('p[role=status]')

const fetched = {
  base: 'USD',
  enabled: true,
  source_date: '2026-12-14',
  fetched_at: 1765843200, // 2025-12-16 00:00 UTC
  last_error_at: null,
  last_error: null,
  rates: { USD: '1.0000000000', EUR: '0.9213456789', JPY: '155.1200000000' },
}

const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

/** How many lines the first occurrence of `text` inside `scope` is rendered on (0 when absent). */
const lineCount = (scope: Locator, text: string) =>
  scope.evaluate((el, text) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(text) ?? -1
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + text.length)
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
    }
    return 0
  }, text)

async function open(page: Page) {
  await page.goto('/settings')
  await expect(page.locator('main#main').getByRole('heading', { level: 1, name: strings.nav.settings })).toBeVisible()
  await expect(card(page)).toBeVisible()
}

test('real core with fetching disabled: the card says so on load and Refresh is disabled', async ({ page }) => {
  await open(page)
  await expect(card(page).getByText(R.neverFetched)).toBeVisible()
  await expect(card(page).getByRole('table')).toHaveCount(0)
  await expect(status(page)).toHaveText(R.disabled)
  await expect(refreshButton(page)).toBeDisabled()
})

test('a failed last fetch shows the warning; long error text wraps, timestamps stay on one line at 320px', async ({ page }) => {
  const error = `upstream answered HTTP 503 ${'x'.repeat(200)}`
  await page.route('**/api/rates', (route) =>
    json(route, 200, { ...fetched, last_error_at: 1765881296, last_error: error }),
  )
  await page.setViewportSize({ width: 320, height: 800 })
  await open(page)
  await expect(card(page).getByText('2026-12-14')).toBeVisible()
  for (const when of ['2025-12-16 10:34 UTC', '2025-12-16 00:00 UTC']) {
    expect(await lineCount(card(page), when), `${when} on one line`).toBe(1)
  }

  const warning = card(page).getByRole('alert')
  await expect(warning).toContainText(`${R.lastError} 2025-12-16 10:34 UTC`)
  await expect(warning).toContainText(error)
  await expectNoHorizontalOverflow(page)

  // The stored rates are still shown next to the error.
  await expect(card(page).getByText('2026-12-14')).toBeVisible()
  await expect(card(page).getByText('2025-12-16 00:00 UTC')).toBeVisible()
  await expect(card(page).getByRole('row', { name: 'EUR' })).toContainText('0.9213')
  await expect(card(page).getByRole('row', { name: 'GBP' })).toContainText(R.noRate)
})

test('an empty status line takes no space; a refresh message still shows in it', async ({ page }) => {
  let refreshed = false
  await page.route('**/api/rates', (route) =>
    json(route, 200, refreshed ? { ...fetched, source_date: '2026-12-15', fetched_at: 1765929600 } : fetched),
  )
  await page.route('**/api/rates/refresh', (route) => {
    refreshed = true
    return json(route, 202, { status: 'started' })
  })
  await open(page)
  await expect(card(page).getByText('2026-12-14')).toBeVisible()
  await expect(status(page)).toHaveText('')
  const header = await card(page).getByRole('heading', { name: R.title }).locator('..').boundingBox()
  const details = await card(page).locator('dl').boundingBox()
  expect(details!.y - (header!.y + header!.height)).toBeLessThanOrEqual(24)

  await refreshButton(page).click()
  await expect(status(page)).toHaveText(R.updated)
  await expect(status(page)).toBeVisible()
})

test('Refresh: 202, then the polled rates show the new date', async ({ page }) => {
  let refreshed = false
  await page.route('**/api/rates', (route) =>
    json(route, 200, refreshed ? { ...fetched, source_date: '2026-12-15', fetched_at: 1765929600 } : fetched),
  )
  await page.route('**/api/rates/refresh', (route) => {
    refreshed = true
    return json(route, 202, { status: 'started' })
  })
  await open(page)
  await expect(card(page).getByText('2026-12-14')).toBeVisible()

  await refreshButton(page).click()
  await expect(status(page)).toHaveText(R.updated)
  await expect(card(page).getByText('2026-12-15')).toBeVisible()
  await expect(card(page).getByText('2025-12-17 00:00 UTC')).toBeVisible()
  await expect(refreshButton(page)).toBeEnabled()
})

test('Refresh within a minute: 429 → try again in N seconds', async ({ page }) => {
  await page.route('**/api/rates', (route) => json(route, 200, fetched))
  await page.route('**/api/rates/refresh', (route) =>
    json(route, 429, { error: 'refreshed less than a minute ago' }, { 'Retry-After': '42' }),
  )
  await open(page)

  await refreshButton(page).click()
  await expect(status(page)).toHaveText(R.retryIn(42))
  await expect(refreshButton(page)).toBeEnabled()
})
