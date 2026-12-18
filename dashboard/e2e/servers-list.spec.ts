import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { COLUMNS, isSortable, MAX_WIDTH, MIN_WIDTH } from '../src/servers/list'
import { LIST_PREFS_KEY } from '../src/servers/listPrefs'
import { strings } from '../src/strings'
import { SEEDED_LIST, SEEDED_LIST_SERVERS, SEEDED_SERVER } from './admin'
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
  await main(page).getByRole('searchbox', { name: S.search }).focus()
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

  // The frame is the next Tab stop after the search box.
  const frame = tableFrame(page)
  await main(page).getByRole('searchbox', { name: S.search }).focus()
  await page.keyboard.press('Tab')
  await expect(frame).toBeFocused()
  // WebKit now and then drops the first key right after a focus change, so press until it lands.
  await expect(async () => {
    await page.keyboard.press('ArrowRight')
    expect(await frame.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  }).toPass({ timeout: 5000 })
  await expectNoSeriousAxeViolations(page)
})

test('at 1440 px the default columns fit: the frame does not scroll and is not a Tab stop', async ({ page }) => {
  await openList(page)
  const frame = tableFrame(page)
  expect(await frame.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(frame).not.toHaveAttribute('tabindex')
})

// --- Tabs, search and sort (Task 5), on the read-only dataset seeded by auth.setup.ts -------------------------------

type SeededName = (typeof SEEDED_LIST_SERVERS)[number]['name']

/** The run tag of the seeded list and its hostnames by name; read lazily, as setup writes the file. */
function seeded() {
  const { tag } = JSON.parse(readFileSync(SEEDED_LIST, 'utf8')) as { tag: string }
  const host = Object.fromEntries(SEEDED_LIST_SERVERS.map((s) => [s.name, `${s.name}-${tag}${s.suffix}`]))
  return { tag, host: host as Record<SeededName, string>, all: SEEDED_LIST_SERVERS.map((s) => host[s.name]) }
}

function tab(page: Page, status: keyof typeof S.statuses, count: number) {
  return main(page).getByRole('tab', { name: `${S.statuses[status]} ${count}`, exact: true })
}

function searchBox(page: Page) {
  return main(page).getByRole('searchbox', { name: S.search })
}

/** The seeded hostnames the table shows, in its order. */
function tableHosts(page: Page, tag: string) {
  return main(page).getByRole('table').getByRole('link', { name: new RegExp(tag) })
}

function sortButton(page: Page, label: string) {
  return header(page, label).getByRole('button', { name: label, exact: true })
}

async function open(page: Page, query: string) {
  await page.goto(`/servers${query}`)
  await page.waitForLoadState('networkidle')
  await expect(searchBox(page)).toBeVisible()
}

test('each tab shows its rows and count, the counts follow the search, and arrow keys move between tabs', async ({
  page,
}) => {
  const { tag, host, all } = seeded()
  await open(page, `?q=${tag}`)
  // Active is the default tab.
  await expect(tab(page, 'active', 4)).toHaveAttribute('aria-selected', 'true')
  await expect(tab(page, 'all', 6)).toBeVisible()
  await expect(tab(page, 'inactive', 2)).toBeVisible()
  await expect(tableHosts(page, tag)).toHaveText([host.alpha, host.bravo, host.charlie, host.delta])

  await tab(page, 'all', 6).click()
  await expect(page).toHaveURL(/[?&]status=all\b/)
  await expect(tableHosts(page, tag)).toHaveText(all)

  await tab(page, 'inactive', 2).click()
  await expect(tableHosts(page, tag)).toHaveText([host.echo, host.foxtrot])

  // Provider "List B <tag>": bravo (active) and echo (inactive).
  await searchBox(page).fill(`List B ${tag}`)
  await expect(tab(page, 'all', 2)).toBeVisible()
  await expect(tab(page, 'active', 1)).toBeVisible()
  await expect(tab(page, 'inactive', 1)).toHaveAttribute('aria-selected', 'true')
  await expect(tableHosts(page, tag)).toHaveText([host.echo])
  await expectNoSeriousAxeViolations(page)

  await tab(page, 'inactive', 1).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(tab(page, 'active', 1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(tab(page, 'active', 1)).toHaveAttribute('aria-selected', 'true')
  await expect(tableHosts(page, tag)).toHaveText([host.bravo])
})

test('search is case-insensitive and narrows the table; a search with no match says so', async ({ page }) => {
  const { tag, host, all } = seeded()
  await open(page, '?status=all')
  // foxtrot's label, upper-cased.
  await searchBox(page).fill(`LABEL-${tag}`.toUpperCase())
  await expect(tableHosts(page, tag)).toHaveText([host.foxtrot])
  await expect(page).toHaveURL(new RegExp(`[?&]q=label-${tag}`, 'i'))
  await searchBox(page).fill(`${tag}-nothing-matches`)
  await expect(main(page).getByText(S.noMatches)).toBeVisible()
  await expect(tab(page, 'all', 0)).toBeVisible()
  // Digits stay plain in the URL.
  await searchBox(page).fill('12345')
  await expect(page).toHaveURL(/[?&]q=12345(&|$)/)
})

test('below md the cards follow the tab, search and sort, with 44 px tabs and search box', async ({ page }) => {
  const { tag, host, all } = seeded()
  await page.setViewportSize({ width: 390, height: 800 })
  await open(page, `?q=${tag}&status=inactive&sort=hostname&dir=desc`)
  await expect(main(page).getByRole('table')).toBeHidden()
  const cards = main(page).getByRole('link', { name: new RegExp(tag) })
  await expect(cards).toHaveCount(2)
  await expect(cards.nth(0)).toContainText(host.foxtrot)
  await expect(cards.nth(1)).toContainText(host.echo)

  await searchBox(page).fill(`echo-${tag}`)
  await expect(cards).toHaveCount(1)
  for (const target of [tab(page, 'all', 1), tab(page, 'active', 0), tab(page, 'inactive', 1), searchBox(page)]) {
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  await expectNoHorizontalOverflow(page)
  await expectNoSeriousAxeViolations(page)
})

test('a scalar header click sorts asc then desc with aria-sort; Labels, IPs and flags headers are not buttons', async ({
  page,
}) => {
  const { tag, host, all } = seeded()
  await allColumns(page, Object.fromEntries(COLUMNS.map((c) => [c.id, c.width])))
  await open(page, `?q=${tag}&status=all`)
  for (const c of COLUMNS) {
    await expect(header(page, c.label).getByRole('button'), c.label).toHaveCount(isSortable(c.id) ? 1 : 0)
  }
  await expect(main(page).locator('th[aria-sort]')).toHaveCount(0)

  // Monthly: foxtrot 2.00, bravo 4.00, alpha 5.00, echo 7.00; one_time (charlie) and no rate (delta) last.
  await sortButton(page, C.price).click()
  await expect(header(page, C.price)).toHaveAttribute('aria-sort', 'ascending')
  await expect(page).toHaveURL(/[?&]sort=price\b/)
  await expect(tableHosts(page, tag)).toHaveText([host.foxtrot, host.bravo, host.alpha, host.echo, host.charlie, host.delta])
  await sortButton(page, C.price).click()
  await expect(header(page, C.price)).toHaveAttribute('aria-sort', 'descending')
  await expect(page).toHaveURL(/[?&]dir=desc\b/)
  await expect(tableHosts(page, tag)).toHaveText([host.echo, host.alpha, host.bravo, host.foxtrot, host.charlie, host.delta])

  // By keyboard: Enter, then Space.
  await sortButton(page, C.hostname).focus()
  await page.keyboard.press('Enter')
  await expect(header(page, C.hostname)).toHaveAttribute('aria-sort', 'ascending')
  await expect(header(page, C.price)).not.toHaveAttribute('aria-sort')
  await expect(tableHosts(page, tag)).toHaveText(all)
  await page.keyboard.press('Space')
  await expect(header(page, C.hostname)).toHaveAttribute('aria-sort', 'descending')
  await expect(tableHosts(page, tag)).toHaveText([...all].reverse())
})

test('tab, search and sort survive a reload; Back steps through tabs and sorts, not keystrokes', async ({ page }) => {
  const { tag, host, all } = seeded()
  await open(page, `?q=${tag}`)
  await tab(page, 'all', 6).click()
  await sortButton(page, C.hostname).click()
  await sortButton(page, C.hostname).click()
  await expect(header(page, C.hostname)).toHaveAttribute('aria-sort', 'descending')

  await reload(page)
  await expect(tab(page, 'all', 6)).toHaveAttribute('aria-selected', 'true')
  await expect(searchBox(page)).toHaveValue(tag)
  await expect(header(page, C.hostname)).toHaveAttribute('aria-sort', 'descending')
  await expect(tableHosts(page, tag)).toHaveText([...all].reverse())

  await page.goBack()
  await expect(header(page, C.hostname)).toHaveAttribute('aria-sort', 'ascending')
  await page.goBack()
  await expect(main(page).locator('th[aria-sort]')).toHaveCount(0)
  await expect(tab(page, 'all', 6)).toHaveAttribute('aria-selected', 'true')
  await page.goBack()
  await expect(tab(page, 'active', 4)).toHaveAttribute('aria-selected', 'true')

  // Typing replaces the entry: Back from a typed search returns to the tab before it.
  await tab(page, 'inactive', 2).click()
  await searchBox(page).clear()
  await searchBox(page).pressSequentially(`echo-${tag}`)
  await expect(tableHosts(page, tag)).toHaveText([host.echo])
  await page.goBack()
  await expect(tab(page, 'active', 4)).toHaveAttribute('aria-selected', 'true')
  await expect(searchBox(page)).toHaveValue(tag)
})

test('garbage parameters show the defaults', async ({ page }) => {
  const { tag, host, all } = seeded()
  await open(page, `?status=nope&sort=labels&dir=up&q=${tag}`)
  await expect(tab(page, 'active', 4)).toHaveAttribute('aria-selected', 'true')
  await expect(main(page).locator('th[aria-sort]')).toHaveCount(0)
  await expect(tableHosts(page, tag)).toHaveText([host.alpha, host.bravo, host.charlie, host.delta])
})
