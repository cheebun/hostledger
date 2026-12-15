import type { Locator, Page } from '@playwright/test'
import { nav } from '../src/nav'
import { expect, expectNoHorizontalOverflow, test } from './fixtures'

const menuButton = (page: Page) => page.getByRole('button', { name: 'Open navigation' })
const drawer = (page: Page) => page.getByRole('dialog', { name: 'hostledger' })
const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const containsFocus = (el: Locator) => el.evaluate((node) => node.contains(document.activeElement))

async function expectNoStyleElements(page: Page) {
  expect(await page.evaluate(() => document.querySelectorAll('style').length)).toBe(0)
}

for (const width of [320, 1440]) {
  for (const { to, label } of nav) {
    test(`${to} at ${width}px renders in the frame with its nav item active`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(to)
      await expect(page.locator('main#main').getByRole('heading', { level: 1, name: label })).toBeVisible()
      await expect(page).toHaveTitle(`${label} · hostledger`)
      await expectNoHorizontalOverflow(page)

      if (width < 1024) {
        await expect(page.getByRole('banner')).toContainText(label)
        await menuButton(page).click()
        await expect(drawer(page)).toBeVisible()
      }
      for (const other of nav) {
        const link = mainNav(page).getByRole('link', { name: other.label })
        if (other.to === to) await expect(link).toHaveAttribute('aria-current', 'page')
        else await expect(link).not.toHaveAttribute('aria-current')
      }
      await expectNoHorizontalOverflow(page)
    })
  }
}

// No sub-page route exists yet, so a not-found sub-path stands in: matching is by path, the page does not matter.
for (const [path, active] of [
  ['/servers/12', '/servers'],
  ['/catalogs/providers/12', '/catalogs/providers'],
  ['/serversx', undefined],
] as const) {
  test(`${path} marks ${active ?? 'no entry'} active and never Dashboard`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await page.goto(path)
    await expect(page.locator('main#main').getByRole('heading', { level: 1 })).toBeVisible()
    for (const other of nav) {
      const link = mainNav(page).getByRole('link', { name: other.label })
      if (other.to === active) await expect(link).toHaveAttribute('aria-current', 'page')
      else await expect(link).not.toHaveAttribute('aria-current')
    }
  })
}

test('sidebar from 1024px, top bar with menu button below', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/')
  await expect(page.getByRole('complementary')).toBeVisible()
  await expect(mainNav(page)).toBeVisible()
  await expect(menuButton(page)).toBeHidden()

  await page.setViewportSize({ width: 1023, height: 800 })
  await expect(menuButton(page)).toBeVisible()
  await expect(page.getByRole('complementary')).toBeHidden()
  await expect(mainNav(page)).toBeHidden()
  // Exactly one theme menu is reachable per breakpoint.
  await expect(page.getByRole('button', { name: 'Theme' })).toHaveCount(1)
})

test('drawer traps focus, closes on Escape and on navigation, and returns focus', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/')
  await menuButton(page).click()
  await expect(drawer(page)).toBeVisible()
  await expect.poll(() => containsFocus(drawer(page))).toBe(true)
  await expectNoStyleElements(page)
  await expectNoHorizontalOverflow(page)

  // More Tabs (both directions) than the drawer has focusable elements: focus never leaves it.
  for (const key of [...Array(8).fill('Tab'), ...Array(8).fill('Shift+Tab')]) {
    await page.keyboard.press(key)
    await expect.poll(() => containsFocus(drawer(page))).toBe(true)
  }

  await page.keyboard.press('Escape')
  await expect(drawer(page)).toBeHidden()
  await expect(menuButton(page)).toBeFocused()

  await menuButton(page).click()
  await drawer(page).getByRole('link', { name: 'Servers' }).click()
  await expect(page).toHaveURL(/\/servers$/)
  await expect(drawer(page)).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: 'Servers' })).toBeVisible()
})

test('theme menu opens in the frame without inline styles', async ({ page }) => {
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    await page.getByRole('button', { name: 'Theme' }).click()
    await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toBeVisible()
    await expectNoStyleElements(page)
    await expectNoHorizontalOverflow(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toBeHidden()
  }
})

test('skip link is the first Tab stop and moves focus to the content', async ({ page, browserName }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  // Safari's default Tab skips links; Option+Tab is its keyboard path to them.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('main#main')).toBeFocused()
})

test('300-character unknown path shows the not-found page without overflow at 320px', async ({ page }) => {
  const path = `/${'a'.repeat(299)}`
  expect(path).toHaveLength(300)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(path)
  await expect(page.locator('main#main').getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
  await expect(page.getByText(path, { exact: true })).toBeVisible()
  await expect(menuButton(page)).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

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
