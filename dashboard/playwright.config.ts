import process from 'node:process'
import { defineConfig, devices } from '@playwright/test'
import { AUTH_STATE } from './e2e/admin'

// Tests the BUILT dashboard: run `pnpm --dir dashboard build` before `pnpm --dir dashboard e2e`.
const port = Number(process.env.E2E_PORT ?? 18321)
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // CI runs shards; the workflow merges their blob reports into one HTML report.
  reporter: process.env.CI ? [['list'], ['blob']] : 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    // Signs in once; both browsers start every test with that session.
    { name: 'setup', testMatch: /auth\.setup\.ts$/ },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], storageState: AUTH_STATE },
      dependencies: ['setup'],
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'], storageState: AUTH_STATE },
      dependencies: ['setup'],
    },
  ],
  webServer: {
    command: `node e2e/start-core.mjs ${port}`,
    url: `${baseURL}/healthz`,
    reuseExistingServer: false,
    // Includes the cargo debug build on a cold cache.
    timeout: 600_000,
    // SIGTERM lets start-core.mjs stop the core and remove the temp database dir.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    stdout: 'pipe',
    stderr: 'pipe',
  },
})
