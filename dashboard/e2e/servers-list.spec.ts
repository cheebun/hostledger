import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { COLUMNS, MAX_WIDTH, MIN_WIDTH } from '../src/servers/list'
import { LIST_PREFS_KEY } from '../src/servers/listPrefs'
import { strings } from '../src/strings'
import { SEEDED_SERVER } from './admin'
import { expect, expectNoHorizontalOverflow, expectNoSeriousAxeViolations, test } from './fixtures'

// Tests only read the shared list; column widths live in each test's own localStorage.
test.describe.configure({ mode: 'parallel' })

const S = strings.servers
const C = S.columns

function main(page: Page) {
  return page.locator('main#main')
}

function handle(page: Page, label: string) {
  return main(page).getByRole('separator', { name: S.resizeColumn(label) })
}

function header(page: Page, label: string) {
  return main(page).getByRole('columnheader', { name: label, exact: true })
}

/** Opens the list and waits for its requests: a reload that cuts one off is a page error on WebKit. */
async function openList(page: Page) {
  await page.goto('/servers')
  await page.waitForLoadState('networkidle')
  await expect(main(page).getByRole('table')).toBeVisible()
}

async function reload(page: Page) {
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(main(page).getByRole('table')).toBeVisible()
}

async function headerWidth(page: Page, label: string): Promise<number> {
  return (await header(page, label).boundingBox())!.width
}

/** Drags the handle by `dx` px with the mouse. */
async function drag(page: Page, label: string, dx: number) {
  const box = (await handle(page, label).boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y, { steps: 4 })
  await page.mouse.move(x + dx, y, { steps: 4 })
  await page.mouse.up()
}

test.beforeEach(async ({ page }) => {
  // Wide enough that the default columns fit unscaled, so a px of drag is a px of width.
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('a pointer drag widens a column, and the width survives a reload', async ({ page }) => {
  await openList(page)
  const before = await headerWidth(page, C.provider)
  await drag(page, C.provider, 80)
  await expect(handle(page, C.provider)).toHaveAttribute('aria-valuenow', '220')
  expect(await headerWidth(page, C.provider)).toBeGreaterThan(before + 40)
  await reload(page)
  await expect(handle(page, C.provider)).toHaveAttribute('aria-valuenow', '220')
})

test(`a drag stops at ${MIN_WIDTH} px, and the minimum survives a reload`, async ({ page }) => {
  await openList(page)
  await drag(page, C.location, -400)
  await expect(handle(page, C.location)).toHaveAttribute('aria-valuenow', String(MIN_WIDTH))
  expect(Math.round(await headerWidth(page, C.location))).toBe(MIN_WIDTH)
  await reload(page)
  await expect(handle(page, C.location)).toHaveAttribute('aria-valuenow', String(MIN_WIDTH))
})

test('the handle is reached by Tab, announced as a separator with its value, and arrow keys resize by 8 / 32 px', async ({
  page,
}) => {
  await openList(page)
  await main(page).getByRole('link', { name: S.new }).focus()
  await page.keyboard.press('Tab')
  const hostname = handle(page, C.hostname)
  await expect(hostname).toBeFocused()
  await expect(hostname).toHaveAttribute('aria-orientation', 'vertical')
  await expect(hostname).toHaveAttribute('aria-valuenow', String(COLUMNS[0].width))
  await expect(hostname).toHaveAttribute('aria-valuemin', String(MIN_WIDTH))
  await expect(hostname).toHaveAttribute('aria-valuemax', String(MAX_WIDTH))

  await page.keyboard.press('ArrowRight')
  await expect(hostname).toHaveAttribute('aria-valuenow', '248')
  await page.keyboard.press('Shift+ArrowRight')
  await expect(hostname).toHaveAttribute('aria-valuenow', '280')
  await page.keyboard.press('ArrowLeft')
  await expect(hostname).toHaveAttribute('aria-valuenow', '272')
  await page.keyboard.press('Shift+ArrowLeft')
  await expect(hostname).toHaveAttribute('aria-valuenow', '240')
  await page.keyboard.press('Shift+ArrowLeft')
  await expect(hostname).toHaveAttribute('aria-valuenow', '208')
  await expectNoSeriousAxeViolations(page)
  await reload(page)
  await expect(handle(page, C.hostname)).toHaveAttribute('aria-valuenow', '208')
})

test('double-click on the handle resets the default width, and the reset survives a reload', async ({ page }) => {
  await openList(page)
  const defaultWidth = await headerWidth(page, C.price)
  await drag(page, C.price, 60)
  await expect(handle(page, C.price)).toHaveAttribute('aria-valuenow', '210')
  await handle(page, C.price).dblclick()
  await expect(handle(page, C.price)).toHaveAttribute('aria-valuenow', '150')
  expect(Math.round(await headerWidth(page, C.price))).toBe(Math.round(defaultWidth))
  await reload(page)
  await expect(handle(page, C.price)).toHaveAttribute('aria-valuenow', '150')
})

/** Seeds the list preferences: every column on, at `widths` (default: each at the maximum). */
function allColumns(page: Page, widths: Partial<Record<string, number>> = {}) {
  const prefs = {
    visible: COLUMNS.map((c) => c.id),
    widths: Object.fromEntries(COLUMNS.map((c) => [c.id, widths[c.id] ?? MAX_WIDTH])),
    shortHostnames: false,
  }
  return page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [LIST_PREFS_KEY, JSON.stringify({ state: prefs, version: 0 })],
  )
}

function tableFrame(page: Page) {
  return main(page).getByRole('region', { name: S.tableRegion })
}

/** The narrowest rendered column header, in px. */
async function narrowestColumn(page: Page): Promise<number> {
  const widths = await main(page)
    .getByRole('columnheader')
    .evaluateAll((ths) => ths.map((th) => th.getBoundingClientRect().width))
  return Math.min(...widths)
}

test.describe('every column on and at its widest', () => {
  test.beforeEach(async ({ page }) => {
    await allColumns(page)
  })

  for (const width of [768, 1024, 1440]) {
    test(`${width}px: columns keep ${MIN_WIDTH} px, the page never scrolls sideways, long values end in an ellipsis`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await openList(page)
      await expect(main(page).getByRole('columnheader')).toHaveCount(COLUMNS.length)
      expect(await narrowestColumn(page)).toBeGreaterThanOrEqual(MIN_WIDTH)
      await expectNoHorizontalOverflow(page)
      // 22 columns at 48 px fit at 1440 but not at 768 or 1024.
      const frame = tableFrame(page)
      const scrolls = await frame.evaluate((el) => el.scrollWidth > el.clientWidth)
      expect(scrolls, 'the frame scrolls sideways').toBe(width < 1440)
      if (scrolls) await expect(frame).toHaveAttribute('tabindex', '0')

      const table = main(page).getByRole('table')
      const { hostname } = JSON.parse(readFileSync(SEEDED_SERVER, 'utf8')) as { hostname: string }
      const link = table.getByRole('link', { name: hostname, exact: true })
      const clip = await link.evaluate((el) => ({
        overflow: getComputedStyle(el).textOverflow,
        cut: el.scrollWidth > el.clientWidth,
      }))
      expect(clip).toEqual({ overflow: 'ellipsis', cut: true })
      if (width === 1440) await expectNoSeriousAxeViolations(page)
    })
  }
})

test(`768px, every column on, one at ${MIN_WIDTH} px: no column renders narrower, and the frame scrolls by keyboard`, async ({
  page,
}) => {
  await allColumns(page, { location: MIN_WIDTH })
  await page.setViewportSize({ width: 768, height: 900 })
  await openList(page)
  await expect(main(page).getByRole('columnheader')).toHaveCount(COLUMNS.length)
  expect(await narrowestColumn(page)).toBeGreaterThanOrEqual(MIN_WIDTH)
  await expectNoHorizontalOverflow(page)

  const frame = tableFrame(page)
  await frame.focus()
  await expect(frame).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => frame.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  await expectNoSeriousAxeViolations(page)
})

test('at 1440 px the default columns fit: the frame does not scroll and is not a Tab stop', async ({ page }) => {
  await openList(page)
  const frame = tableFrame(page)
  expect(await frame.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(frame).not.toHaveAttribute('tabindex')
})
