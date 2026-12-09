import { test as base, expect, type Page } from '@playwright/test'

declare global {
  interface Window {
    __cspViolations?: string[]
  }
}

/** Every test fails on a console error, an uncaught page error or a CSP violation. */
export const test = base.extend<{ cleanPage: void }>({
  cleanPage: [
    async ({ page }, use) => {
      const problems: string[] = []
      await page.addInitScript(() => {
        window.__cspViolations = []
        document.addEventListener('securitypolicyviolation', (e) => {
          window.__cspViolations?.push(`${e.violatedDirective} blocked ${e.blockedURI || 'inline'}`)
        })
      })
      page.on('console', (msg) => {
        if (msg.type() === 'error' || msg.text().includes('Content Security Policy')) {
          problems.push(`console.${msg.type()}: ${msg.text()}`)
        }
      })
      page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`))

      await use()

      // Only the last document's violations are visible here; earlier ones also hit the console.
      const csp = await page.evaluate(() => window.__cspViolations ?? []).catch(() => [])
      problems.push(...csp.map((v) => `CSP violation: ${v}`))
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
