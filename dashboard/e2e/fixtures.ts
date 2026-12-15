import AxeBuilder from '@axe-core/playwright'
import { test as base, expect, type ConsoleMessage, type Page } from '@playwright/test'

declare global {
  interface Window {
    __reportCsp?: (violation: string) => void
  }
}

/** A console error a test causes on purpose: its text, logged for a request to this path (no query): exactly this
 * string, or matching this pattern when the path holds an id only known at run time. */
export type ConsoleAllowance = { text: RegExp; path: string | RegExp }

/** The browser's log line for a failed request answered with `status` (a 3-digit pattern, e.g. `'401'`, `'50\\d'`). */
export const failedResource = (status: string): RegExp =>
  new RegExp(`^Failed to load resource: the server responded with a status of ${status}\\b`)

/** Every test fails on a console error, an uncaught page error or a CSP violation on any document it loaded. */
export const test = base.extend<{ cleanPage: void; allowedConsoleErrors: ConsoleAllowance[] }>({
  /** Console errors a test causes on purpose (e.g. the browser's log line for a mocked 5xx); set with `test.use`. */
  allowedConsoleErrors: [[], { option: true }],
  cleanPage: [
    async ({ page, allowedConsoleErrors }, use) => {
      const problems: string[] = []
      // A binding survives navigations, so violations from every document land here as they happen.
      await page.exposeBinding('__reportCsp', (_source, violation: string) => {
        problems.push(`CSP violation: ${violation}`)
      })
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (e) => {
          window.__reportCsp?.(`${e.violatedDirective} blocked ${e.blockedURI || 'inline'}`)
        })
      })
      const allowed = (msg: ConsoleMessage) => {
        const url = msg.location().url
        const path = url ? new URL(url).pathname : ''
        return allowedConsoleErrors.some(
          (a) => (typeof a.path === 'string' ? a.path === path : a.path.test(path)) && a.text.test(msg.text()),
        )
      }
      page.on('console', (msg) => {
        if (msg.type() === 'error' && allowed(msg)) return
        if (msg.type() === 'error' || msg.text().includes('Content Security Policy')) {
          problems.push(`console.${msg.type()}: ${msg.text()}`)
        }
      })
      page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`))

      await use()

      // Round-trip to the page so binding calls still in flight are delivered before the check.
      await page.evaluate(() => 0).catch(() => {})
      expect(problems, problems.join('\n')).toEqual([])
    },
    { auto: true },
  ],
})

export { expect }

export async function expectNoHorizontalOverflow(page: Page) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(scrollWidth, `scrollWidth ${scrollWidth} > clientWidth ${clientWidth}`).toBeLessThanOrEqual(clientWidth)
}

/** Resolves once no CSS transition or animation is running, so popups are measured at their final size. */
export async function settled(page: Page) {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
}

export async function expectNoSeriousAxeViolations(page: Page) {
  // Base UI's visually hidden focus guards get an unnamed role="button" on WebKit on purpose (VoiceOver focus trap).
  const { violations } = await new AxeBuilder({ page }).exclude('[data-base-ui-focus-guard]').analyze()
  const serious = violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
  expect(serious, serious.join('\n')).toEqual([])
}
