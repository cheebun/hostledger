import { test as base, expect, type Page } from '@playwright/test'

declare global {
  interface Window {
    __reportCsp?: (violation: string) => void
  }
}

/** Every test fails on a console error, an uncaught page error or a CSP violation on any document it loaded. */
export const test = base.extend<{ cleanPage: void }>({
  cleanPage: [
    async ({ page }, use) => {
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
      page.on('console', (msg) => {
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
