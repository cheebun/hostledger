import { readFileSync } from 'node:fs'
import type { Locator, Page } from '@playwright/test'
import { formatMoney } from '../src/lib/money'
import { COLUMNS, isSortable, MAX_WIDTH, MIN_WIDTH } from '../src/servers/list'
import { LIST_PREFS_KEY } from '../src/servers/listPrefs'
import { strings } from '../src/strings'
import { SEEDED_LIST, SEEDED_LIST_SERVERS, SEEDED_SERVER } from './admin'
import { expect, expectNoHorizontalOverflow, expectNoSeriousAxeViolations, failedResource, settled, test } from './fixtures'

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
  // "New server" ends the toolbar.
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

  // The frame is the next Tab stop after the toolbar, which ends with "New server".
  const frame = tableFrame(page)
  await main(page).getByRole('link', { name: S.new }).focus()
  await page.keyboard.press('Tab')
  await expect(frame).toBeFocused()
  // WebKit now and then drops the first key right after a focus change, so press until it lands.
  await expect(async () => {
    await page.keyboard.press('ArrowRight')
    expect(await frame.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  }).toPass({ timeout: 5000 })
  await expectNoSeriousAxeViolations(page)
})

test(`768px, every column on, Flags at ${MIN_WIDTH} px: badges end in an ellipsis or wrap out of sight, never past their cell`, async ({
  page,
}) => {
  await allColumns(page, { flags: MIN_WIDTH })
  await page.setViewportSize({ width: 768, height: 900 })
  await page.goto('/servers?status=all')
  await page.waitForLoadState('networkidle')
  const lists = main(page).getByRole('table').getByRole('list', { name: S.flags })
  await expect(lists.first()).toBeVisible()
  const badges = await lists.evaluateAll((uls) =>
    uls.flatMap((ul) => {
      const cell = ul.closest('td')!.getBoundingClientRect()
      const clip = ul.getBoundingClientRect()
      return [...ul.querySelectorAll('li')].map((li) => {
        const box = li.getBoundingClientRect()
        return {
          text: li.textContent,
          // A badge wrapped below the list's one-line box is out of sight, not clipped.
          shown: box.top < clip.bottom,
          cut: li.scrollWidth > li.clientWidth,
          ellipsis: getComputedStyle(li).textOverflow === 'ellipsis',
          pastCell: Math.round(Math.max(box.right - cell.right, cell.left - box.left, box.bottom - cell.bottom, cell.top - box.top)),
        }
      })
    }),
  )
  const shown = badges.filter((b) => b.shown)
  expect(shown.filter((b) => b.pastCell > 0), 'shown badges past their cell (px)').toEqual([])
  expect(shown.filter((b) => b.cut && !b.ellipsis), 'cut without an ellipsis').toEqual([])
  expect(shown.some((b) => b.cut), 'at 48 px some badge is cut').toBe(true)
  // The full flags stay in the DOM text, so screen readers get them all.
  for (const text of [S.inactive, S.promo, S.flash, S.keep]) expect(badges.map((b) => b.text)).toContain(text)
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

test('a direction without a valid sort column is dropped from the URL', async ({ page }) => {
  await open(page, '?status=ALL&sort=labels&dir=desc')
  await expect.poll(() => new URL(page.url()).search).toBe('')
  await expect(main(page).locator('th[aria-sort]')).toHaveCount(0)
})

// --- Column chooser and short hostnames (Task 6) ---------------------------------------------------------------------

const DEFAULT_LABELS = COLUMNS.filter((c) => c.defaultVisible).map((c) => c.label)

function columnsButton(page: Page) {
  return main(page).getByRole('button', { name: S.columnsMenu, exact: true })
}

function columnItem(page: Page, label: string) {
  return page.getByRole('menu').getByRole('menuitemcheckbox', { name: label, exact: true })
}

function resetItem(page: Page) {
  return page.getByRole('menu').getByRole('menuitem', { name: S.resetColumns, exact: true })
}

function shortSwitch(page: Page) {
  return main(page).getByRole('switch', { name: S.shortHostnames, exact: true })
}

/** End in the open menu; WebKit now and then drops a key while the focus is still moving into it, so press until it
 * lands (End is idempotent). */
async function pressEndToReset(page: Page) {
  await expect(async () => {
    await page.keyboard.press('End')
    await expect(resetItem(page)).toBeFocused({ timeout: 500 })
  }).toPass({ timeout: 5000 })
}

function headers(page: Page) {
  return main(page).getByRole('columnheader')
}

/** The text a sighted user reads in each element: without its visually hidden parts. */
function seenText(locator: Locator) {
  return locator.evaluateAll((els) =>
    els.map((el) => {
      const copy = el.cloneNode(true) as HTMLElement
      for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove()
      return copy.textContent
    }),
  )
}

test('the column chooser lists every column in the fixed order, shows and hides optional ones in that order, and the choice survives a reload', async ({
  page,
}) => {
  const { tag } = seeded()
  await open(page, `?q=${tag}`)
  await expect(headers(page)).toHaveText(DEFAULT_LABELS)
  await columnsButton(page).click()
  await expect(page.getByRole('menu').getByRole('menuitemcheckbox')).toHaveText(COLUMNS.map((c) => c.label))
  for (const c of COLUMNS) {
    await expect(columnItem(page, c.label), c.label).toHaveAttribute('aria-checked', String(c.defaultVisible))
  }
  // Hostname is always on.
  await expect(columnItem(page, C.hostname)).toHaveAttribute('aria-disabled', 'true')

  // Turned on in reverse order, still shown in the fixed order; the menu stays open between choices.
  await columnItem(page, C.ips).click()
  await columnItem(page, C.plan).click()
  await columnItem(page, C.labels).click()
  await expect(columnItem(page, C.plan)).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()
  const chosen = [C.hostname, C.provider, C.location, C.price, C.next_due, C.flags, C.plan, C.ips]
  await expect(headers(page)).toHaveText(chosen)

  await reload(page)
  await expect(headers(page)).toHaveText(chosen)
  await columnsButton(page).click()
  await expect(columnItem(page, C.labels)).toHaveAttribute('aria-checked', 'false')
  await expect(columnItem(page, C.ips)).toHaveAttribute('aria-checked', 'true')
})

test('Reset restores the default columns and widths, leaves short hostnames on, and survives a reload', async ({ page }) => {
  const { tag } = seeded()
  await open(page, `?q=${tag}`)
  await handle(page, C.hostname).focus()
  await page.keyboard.press('Shift+ArrowRight')
  await expect(handle(page, C.hostname)).toHaveAttribute('aria-valuenow', '272')
  await shortSwitch(page).click()
  await expect(shortSwitch(page)).toBeChecked()
  await columnsButton(page).click()
  await columnItem(page, C.os).click()
  await columnItem(page, C.provider).click()
  await page.keyboard.press('Escape')
  await expect(headers(page)).toHaveText([C.hostname, C.location, C.price, C.next_due, C.labels, C.flags, C.os])

  await columnsButton(page).click()
  await resetItem(page).click()
  await expect(page.getByRole('menu')).toBeHidden()
  await expect(headers(page)).toHaveText(DEFAULT_LABELS)
  await expect(handle(page, C.hostname)).toHaveAttribute('aria-valuenow', String(COLUMNS[0].width))
  await expect(shortSwitch(page)).toBeChecked()

  await reload(page)
  await expect(headers(page)).toHaveText(DEFAULT_LABELS)
  await expect(handle(page, C.hostname)).toHaveAttribute('aria-valuenow', String(COLUMNS[0].width))
  await expect(shortSwitch(page)).toBeChecked()
})

test('short hostnames start off; on, the table and cards show names up to the first dot and keep IP literals, the full name stays the link name, and the choice survives a reload', async ({
  page,
}) => {
  const { tag, host, all } = seeded()
  await open(page, `?q=${tag}&status=all&sort=hostname`)
  const table = main(page).getByRole('table')
  await expect(shortSwitch(page)).not.toBeChecked()
  await expect.poll(() => seenText(tableHosts(page, tag))).toEqual(all)

  await shortSwitch(page).click()
  await expect(shortSwitch(page)).toBeChecked()
  const short = SEEDED_LIST_SERVERS.map((s) => `${s.name}-${tag}`)
  await expect.poll(() => seenText(tableHosts(page, tag))).toEqual(short)
  // The accessible names are still the full hostnames.
  for (const name of all) await expect(table.getByRole('link', { name, exact: true })).toBeVisible()
  await expectNoSeriousAxeViolations(page)

  await reload(page)
  await expect(shortSwitch(page)).toBeChecked()
  await expect.poll(() => seenText(tableHosts(page, tag))).toEqual(short)

  // IP literals stay whole. Seeded here, with their own catalog entries and nothing a run tag search finds, so the
  // shared list's counts that other tests assert stay as they are.
  const plan = `ip-literal-${Math.random().toString(36).slice(2, 10)}`
  const session = await (await page.request.get('/api/auth/session')).json()
  const headers = { 'X-CSRF-Token': session.csrf_token, Origin: new URL(page.url()).origin }
  const refs: Record<string, number> = {}
  for (const [field, kind] of [['provider_id', 'providers'], ['location_id', 'locations'], ['os_id', 'os']]) {
    const res = await page.request.post(`/api/catalogs/${kind}`, { data: { name: `${plan} ${kind}` }, headers })
    expect(res.status(), await res.text()).toBe(201)
    refs[field] = (await res.json()).id
  }
  const literals = ['192.0.2.10', '2001:db8::10']
  for (const hostname of literals) {
    const data = { hostname, plan, ...refs, price_cents: 100, currency: 'USD', term: 'monthly' }
    const res = await page.request.post('/api/servers', { data, headers })
    expect(res.status(), await res.text()).toBe(201)
  }
  await open(page, `?q=${plan}&sort=hostname`)
  await expect.poll(() => seenText(table.getByRole('link'))).toEqual(literals)

  // Cards below md shorten the same way.
  await page.setViewportSize({ width: 390, height: 800 })
  await open(page, `?q=${tag}&status=inactive&sort=hostname`)
  await expect(table).toBeHidden()
  const cards = main(page).getByRole('link', { name: new RegExp(tag) })
  await expect(cards).toHaveCount(2)
  await expect(cards.nth(0)).toHaveAccessibleName(new RegExp(`^${host.echo.replaceAll('.', '\\.')} `))
  const seen = await seenText(cards)
  expect(seen[0]).toContain(`echo-${tag}`)
  expect(seen[0]).not.toContain('.example.com')
  expect(seen[1]).not.toContain('.example.com')
  await expectNoHorizontalOverflow(page)
})

test('the toolbar runs tabs, search, Columns, Short hostnames, New in Tab order; the menu works by keyboard and is axe clean open', async ({
  page,
  browserName,
}) => {
  const { tag } = seeded()
  await open(page, `?q=${tag}`)
  await searchBox(page).focus()
  // WebKit only moves Tab to links and buttons with Option+Tab (its default "Tab highlights" setting is off).
  const tabKey = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
  await page.keyboard.press(tabKey)
  await expect(columnsButton(page)).toBeFocused()
  await page.keyboard.press(tabKey)
  await expect(shortSwitch(page)).toBeFocused()
  await page.keyboard.press(tabKey)
  await expect(main(page).getByRole('link', { name: S.new })).toBeFocused()
  await page.keyboard.press(tabKey)
  await expect(handle(page, C.hostname)).toBeFocused()

  // Space toggles the switch.
  await shortSwitch(page).focus()
  await page.keyboard.press('Space')
  await expect(shortSwitch(page)).toBeChecked()
  await page.keyboard.press('Space')
  await expect(shortSwitch(page)).not.toBeChecked()

  await columnsButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await settled(page)
  await expectNoSeriousAxeViolations(page)
  // End reaches Reset; one up is the last column.
  await pressEndToReset(page)
  await page.keyboard.press('ArrowUp')
  await expect(columnItem(page, C.transferrable)).toBeFocused()
  await page.keyboard.press('Space')
  await expect(columnItem(page, C.transferrable)).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()
  await expect(columnsButton(page)).toBeFocused()
  await expect(headers(page)).toHaveText([...DEFAULT_LABELS, C.transferrable])

  // Enter on Reset closes the menu and restores the defaults.
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await settled(page)
  await pressEndToReset(page)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeHidden()
  await expect(headers(page)).toHaveText(DEFAULT_LABELS)
})

test('below md the column choice leaves the cards alone; Columns, its items and the switch are 44 px targets', async ({
  page,
}) => {
  const { tag } = seeded()
  await page.setViewportSize({ width: 390, height: 800 })
  await open(page, `?q=${tag}&status=all`)
  const cards = main(page).getByRole('link', { name: new RegExp(tag) })
  await expect(cards).toHaveCount(6)
  const before = await seenText(cards)

  await allColumns(page)
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await open(page, `?q=${tag}&status=all`)
    await expect(main(page).getByRole('table')).toBeHidden()
    expect(await seenText(cards), `${width}px`).toEqual(before)
    await expectNoHorizontalOverflow(page)
  }

  await page.setViewportSize({ width: 360, height: 800 })
  await open(page, `?q=${tag}&status=all`)
  for (const target of [columnsButton(page), shortSwitch(page)]) {
    const box = (await target.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.width).toBeGreaterThanOrEqual(44)
  }
  await columnsButton(page).click()
  await settled(page)
  for (const item of await page.getByRole('menu').getByRole('menuitemcheckbox').all()) {
    expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  await resetItem(page).scrollIntoViewIfNeeded()
  expect((await resetItem(page).boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await expectNoHorizontalOverflow(page)
  await expectNoSeriousAxeViolations(page)
})

const T = S.stats
const STAT_LABELS = [T.total, T.active, T.keep, T.monthly, T.yearly]

type Stats = {
  total: number
  active: number
  keep: number
  monthly_cents: number
  yearly_cents: number
  currency: string
  not_converted: number
}

/** The stat row's entries (a term, its value, maybe a note), in order. */
function stats(page: Page) {
  return main(page).getByRole('region', { name: T.label }).locator('dl > div')
}

/** Each stat as `[label, value, note?]`, in order. */
async function shownStats(page: Page): Promise<string[][]> {
  return stats(page).evaluateAll((items) =>
    items.map((item) => [...item.querySelectorAll('dt, dd')].map((el) => el.textContent ?? '')),
  )
}

/** What the stat row should show for a `GET /api/servers/stats` body. */
function expectedStats(s: Stats): string[][] {
  const note = s.not_converted > 0 ? [T.notConverted(s.not_converted)] : []
  return [
    [T.total, String(s.total)],
    [T.active, String(s.active)],
    [T.keep, String(s.keep)],
    [T.monthly, formatMoney(s.monthly_cents, s.currency), ...note],
    [T.yearly, formatMoney(s.yearly_cents, s.currency), ...note],
  ]
}

test('the stat row shows Total, Active, Keep, Monthly and Yearly as GET /api/servers/stats has them', async ({ page }) => {
  await openList(page)
  // Other tests write servers in parallel: read both until one pair agrees, reloading the page between tries.
  let last: Stats | undefined
  await expect
    .poll(async () => {
      last = (await (await page.request.get('/api/servers/stats')).json()) as Stats
      const shown = await shownStats(page)
      if (JSON.stringify(shown) === JSON.stringify(expectedStats(last))) return 'equal'
      await reload(page)
      return { shown, api: last }
    }, { timeout: 15_000 })
    .toBe('equal')
  // The shared dataset's delta is active and has no rate: the note is shown.
  expect(last!.not_converted).toBeGreaterThan(0)
})

test('the not-converted note sits under Monthly and Yearly only, and only when servers are left out', async ({ page }) => {
  let notConverted = 3
  await page.route('/api/servers/stats', (route) =>
    route.fulfill({
      json: {
        total: 12,
        active: 9,
        keep: 4,
        monthly_cents: 123456,
        yearly_cents: 1481472,
        currency: 'EUR',
        not_converted: notConverted,
      },
    }),
  )
  await openList(page)
  await expect.poll(() => shownStats(page)).toEqual([
    [T.total, '12'],
    [T.active, '9'],
    [T.keep, '4'],
    [T.monthly, '€1,234.56', '3 not converted'],
    [T.yearly, '€14,814.72', '3 not converted'],
  ])

  notConverted = 0
  await reload(page)
  await expect.poll(() => shownStats(page)).toEqual([
    [T.total, '12'],
    [T.active, '9'],
    [T.keep, '4'],
    [T.monthly, '€1,234.56'],
    [T.yearly, '€14,814.72'],
  ])
})

test('the stat row sits above the toolbar with 2 per row on phones, 3 from md and 5 from lg', async ({ page }) => {
  await openList(page)
  await expect(stats(page)).toHaveCount(STAT_LABELS.length)
  for (const [width, perRow] of [
    [320, 2],
    [390, 2],
    [768, 3],
    [1440, 5],
  ]) {
    await page.setViewportSize({ width, height: 900 })
    const tops = await stats(page).evaluateAll((items) => items.map((el) => Math.round(el.getBoundingClientRect().top)))
    expect(tops.filter((top) => top === tops[0]).length, `${width}px: ${tops.join(', ')}`).toBe(perRow)
    const rowBottom = Math.max(...(await stats(page).evaluateAll((items) => items.map((el) => el.getBoundingClientRect().bottom))))
    const tabs = (await main(page).getByRole('tablist', { name: S.statusTabs }).boundingBox())!
    expect(rowBottom, `${width}px: above the tabs`).toBeLessThanOrEqual(tabs.y)
    await expectNoHorizontalOverflow(page)
  }
})

test.describe('a failed stats request', () => {
  test.use({ allowedConsoleErrors: [{ text: failedResource('500'), path: '/api/servers/stats' }] })

  test('when GET /api/servers/stats fails, an inline alert takes the stat row\'s place', async ({ page }) => {
    await page.route('/api/servers/stats', (route) => route.fulfill({ status: 500, json: { error: 'internal server error' } }))
    await openList(page)
    const region = main(page).getByRole('region', { name: T.label })
    // Retries on 5xx take ~3 s before the query gives up.
    await expect(region.getByRole('alert')).toHaveText(T.loadFailed, { timeout: 15_000 })
    await expect(stats(page)).toHaveCount(0)
    await expectNoSeriousAxeViolations(page)
  })
})
