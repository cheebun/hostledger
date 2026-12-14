import { expect, test as setup } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, AUTH_STATE } from './admin'

// Login attempt 1 of the run's budget (see auth.spec.ts).
setup('sign in once and save the session', async ({ request, baseURL }) => {
  const res = await request.post('/api/auth/login', {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    // The core accepts a login only from its own origin when an Origin header is present.
    headers: { Origin: baseURL! },
  })
  expect(res.status()).toBe(200)
  await request.storageState({ path: AUTH_STATE })
})
