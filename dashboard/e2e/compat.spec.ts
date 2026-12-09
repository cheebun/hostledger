import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, expectNoHorizontalOverflow, test } from './fixtures'

const dashboardVersion: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const [major, minor] = dashboardVersion.split('.').map(Number)
// Incompatible under the rule for any dashboard version: another major (and, for 0.x, another minor).
const incompatibleVersion = `${major + 1}.${minor + 1}.0`

const alert = (page: Page) => page.getByRole('alert')
const heading = (page: Page) => page.locator('main#main').getByRole('heading', { level: 1 })

type Reply = { status: number; body: unknown }
const versionReply = (version: string): Reply => ({ status: 200, body: { name: 'hostledger-core', version } })

/** Serves `/api/version` from `reply()` (switchable mid-test) and counts the requests. */
async function mockVersion(page: Page, reply: () => Reply) {
  const seen = { count: 0 }
  await page.route('**/api/version', (route) => {
    seen.count++
    const { status, body } = reply()
    return route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) })
  })
  return seen
}

/** Waits until the page has asked for the version more than `before` times, then for the render after it. */
async function versionAnswered(page: Page, seen: { count: number }, before: number) {
  await expect.poll(() => seen.count).toBeGreaterThan(before)
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

test('the real core (a dev build) shows no banner', async ({ page }) => {
  const response = page.waitForResponse((r) => r.url().endsWith('/api/version'))
  await page.goto('/')
  expect((await response).status()).toBe(200)
  await expect(heading(page)).toBeVisible()
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(alert(page)).toHaveCount(0)
})

test('a compatible core shows no banner', async ({ page }) => {
  const seen = await mockVersion(page, () => versionReply(dashboardVersion))
  await page.goto('/')
  await versionAnswered(page, seen, 0)
  await expect(heading(page)).toBeVisible()
  await expect(alert(page)).toHaveCount(0)
})

test('an incompatible core shows a banner that stays dismissed for this core version in this tab', async ({ page }) => {
  let version = incompatibleVersion
  const seen = await mockVersion(page, () => versionReply(version))
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto('/')
  await expect(alert(page)).toHaveText(
    `This dashboard (${dashboardVersion}) may not work with hostledger-core ${incompatibleVersion}. Install matching versions.Dismiss`,
  )
  await alert(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(alert(page)).toHaveCount(0)

  // Client-side navigation.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Servers' }).click()
  await expect(heading(page)).toHaveText('Servers')
  await expect(alert(page)).toHaveCount(0)

  // Full page loads in the same tab.
  for (const load of [() => page.goto('/domains'), () => page.reload()]) {
    const before = seen.count
    await load()
    await versionAnswered(page, seen, before)
    await expect(heading(page)).toBeVisible()
    await expect(alert(page)).toHaveCount(0)
  }

  // Another incompatible core version warns again.
  version = `${major + 2}.0.0`
  await page.reload()
  await expect(alert(page)).toContainText(`hostledger-core ${version}.`)
})

test.describe('with a failing core', () => {
  // The browser logs every mocked 5xx response as a console error; nothing else is allowed.
  test.use({ allowedConsoleErrors: [/^Failed to load resource: the server responded with a status of 50\d\b/] })

  test('an unreachable core shows an error alert whose Retry refetches', async ({ page }) => {
    let reply: Reply = { status: 500, body: { error: 'internal server error' } }
    const seen = await mockVersion(page, () => reply)
    await page.goto('/')
    // The query retries a 500 twice (1 s, then 2 s) before it reports the error.
    await expect(alert(page)).toHaveText('Cannot reach hostledger-core.Retry', { timeout: 15_000 })
    expect(seen.count).toBe(3)

    reply = versionReply(dashboardVersion)
    await alert(page).getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => seen.count).toBe(4)
    await expect(alert(page)).toHaveCount(0)
  })

  for (const [name, reply] of [
    ['incompatible', versionReply(incompatibleVersion)],
    ['unreachable', { status: 503, body: { error: 'unavailable' } }],
  ] as const) {
    test(`the ${name} banner fits 320px with a 44px button`, async ({ page }) => {
      await mockVersion(page, () => reply)
      await page.setViewportSize({ width: 320, height: 800 })
      await page.goto('/')
      await expect(alert(page)).toBeVisible({ timeout: 15_000 })
      await expectNoHorizontalOverflow(page)
      const box = await alert(page).getByRole('button').boundingBox()
      expect(box?.height).toBeGreaterThanOrEqual(44)
      expect(box?.width).toBeGreaterThanOrEqual(44)
    })
  }
})
