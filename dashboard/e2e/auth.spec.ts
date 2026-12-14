import type { Page } from '@playwright/test'
import { strings } from '../src/strings'
import { ADMIN_EMAIL, ADMIN_PASSWORD, AUTH_STATE } from './admin'
import { expect, failedResource, test } from './fixtures'

// Login budget: the core allows 10 login attempts per minute per IP, and every test runs from 127.0.0.1.
// The run makes at most 8: auth.setup.ts 1 (2 with a CI retry) + 3 here per browser × 2 browsers, with no
// retries here. Never raise the core's limit to make room.
test.describe.configure({ mode: 'serial', retries: 0 })

// Signed out: the session check answers 401, which the browser logs as a failed resource.
const SESSION_401 = { text: failedResource('401'), path: '/api/auth/session' }
test.use({ storageState: { cookies: [], origins: [] }, allowedConsoleErrors: [SESSION_401] })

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

test.describe(() => {
  // Wrapped as [value, options]: Playwright reads a bare two-item array whose second item is an object that way.
  const allowed = [SESSION_401, { text: failedResource('401'), path: '/api/auth/login' }]
  test.use({ allowedConsoleErrors: [allowed, { scope: 'test' }] })

  test('a wrong password shows the message, keeps the email and clears the password', async ({ page }) => {
    await page.goto('/login')
    await signIn(page, 'not-the-password') // attempt
    await expect(page.getByRole('alert')).toHaveText(strings.login.invalid)
    expect(new URL(page.url()).pathname).toBe('/login')
    await expect(page.getByLabel(strings.login.email)).toHaveValue(ADMIN_EMAIL)
    await expect(page.getByLabel(strings.login.password)).toHaveValue('')
    await expect(page.getByLabel(strings.login.password)).toBeFocused()
  })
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

test.describe('signed in', () => {
  // The shared session is safe here: the logout request never reaches the core.
  test.use({
    storageState: AUTH_STATE,
    allowedConsoleErrors: [{ text: failedResource('500'), path: '/api/auth/logout' }],
  })

  test('a failed sign-out shows an error and stays signed in', async ({ page }) => {
    await page.goto('/')
    await expect(heading(page)).toHaveText(strings.nav.dashboard)
    // Routed only now: with interception on during the load, WebKit once left route chunks pending.
    await page.route('**/api/auth/logout', (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"internal server error"}' }),
    )
    await page.getByRole('button', { name: strings.signOut }).click()
    await expect(page.getByRole('alert')).toHaveText(strings.signOutFailed)
    expect(new URL(page.url()).pathname).toBe('/')
  })
})
