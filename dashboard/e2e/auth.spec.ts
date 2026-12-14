import type { Page } from '@playwright/test'
import { strings } from '../src/strings'
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './admin'
import { expect, test } from './fixtures'

// Login budget: the core allows 10 login attempts per minute per IP, and every test runs from 127.0.0.1.
// The run makes at most 8: auth.setup.ts 1 (2 with a CI retry) + 3 here per browser × 2 browsers, with no
// retries here. Never raise the core's limit to make room.
test.describe.configure({ mode: 'serial', retries: 0 })

// Signed out: the session check answers 401, which the browser logs as a failed resource.
test.use({
  storageState: { cookies: [], origins: [] },
  allowedConsoleErrors: [/^Failed to load resource: the server responded with a status of 401\b/],
})

const heading = (page: Page) => page.locator('main#main').getByRole('heading', { level: 1 })

async function signIn(page: Page, password: string) {
  await page.getByLabel(strings.login.email).fill(ADMIN_EMAIL)
  await page.getByLabel(strings.login.password).fill(password)
  await page.getByRole('button', { name: strings.login.submit }).click()
}

test('a signed-out visit goes to /login and back after sign-in', async ({ page }) => {
  await page.goto('/servers?q=1')
  await expect(heading(page)).toHaveText(strings.login.title)
  const url = new URL(page.url())
  expect([url.pathname, url.searchParams.get('redirect')]).toEqual(['/login', '/servers?q=1'])

  await signIn(page, ADMIN_PASSWORD) // attempt
  await expect(heading(page)).toHaveText(strings.nav.servers)
  expect(new URL(page.url()).pathname).toBe('/servers')

  // Signed in, /login itself goes home.
  await page.goto('/login')
  await expect(heading(page)).toHaveText(strings.nav.dashboard)
  expect(new URL(page.url()).pathname).toBe('/')
})

test('a wrong password shows the message and stays on /login', async ({ page }) => {
  await page.goto('/login')
  await signIn(page, 'not-the-password') // attempt
  await expect(page.getByRole('alert')).toHaveText(strings.login.invalid)
  expect(new URL(page.url()).pathname).toBe('/login')
})

test('sign out ends the session', async ({ page }) => {
  // Its own session: signing out the shared one would sign out every other test.
  await page.goto('/login')
  await signIn(page, ADMIN_PASSWORD) // attempt
  await expect(heading(page)).toHaveText(strings.nav.dashboard)

  await page.setViewportSize({ width: 360, height: 800 })
  await page.getByRole('button', { name: strings.frame.openNav }).click()
  await page.getByRole('dialog', { name: strings.app.name }).getByRole('button', { name: strings.signOut }).click()
  await expect(heading(page)).toHaveText(strings.login.title)

  await page.goto('/')
  await expect(heading(page)).toHaveText(strings.login.title)
  expect(new URL(page.url()).pathname).toBe('/login')
  expect((await page.request.get('/api/auth/session')).status()).toBe(401)
})
