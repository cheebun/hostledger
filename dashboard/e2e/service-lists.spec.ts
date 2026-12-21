import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { MAX_WIDTH, MIN_WIDTH, type ListColumn } from '../src/components/list/list'
import { priceText } from '../src/components/service/price'
import * as domainList from '../src/domains/list'
import * as miscList from '../src/misc/list'
import { formatMoney } from '../src/lib/money'
import { strings } from '../src/strings'
import { SEEDED_LIST_DOMAINS, SEEDED_LIST_MISC, SEEDED_SERVICE_LIST } from './admin'
import { expect, expectNoHorizontalOverflow, expectNoSeriousAxeViolations, failedResource, settled, test } from './fixtures'

// Tests only read the shared datasets; column widths live in each test's own localStorage.
test.describe.configure({ mode: 'parallel' })

const SV = strings.service
const T = SV.stats

/** The names both seeded service datasets use, in seed order. */
type Seed = 'alpha' | 'bravo' | 'charlie' | 'delta' | 'echo' | 'foxtrot'
const SEEDS: Seed[] = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot']

/** What the shared checks need of one type's list page. */
type Entry = {
  path: string
  /** The type's list strings. */
  S: {
    new: string
    statuses: Record<'all' | 'active' | 'inactive', string>
    statusTabs: string
    search: string
    noMatches: string
    tableRegion: string
    resizeColumn(column: string): string
    columnsMenu: string
    resetColumns: string
    stats: { label: string; loadFailed: string }
  }
  columns: readonly ListColumn[]
  isSortable(id: string): boolean
  prefsKey: string
  statsPath: string
  /** The seeded name of each row, for the dataset's run tag. */
  names(tag: string): Record<Seed, string>
  /** A search that finds one active and one inactive row, outside the name. */
  narrow(tag: string): { q: string; active: Seed; inactive: Seed }
  /** Searches over the other fields, typed in upper case, and the rows each finds under All. */
  searches(tag: string): [q: string, rows: Seed[]][]
  /** Sorts with their expected orders under All (asc, desc); the first is the price. */
  sorts: { id: string; asc: Seed[]; desc: Seed[] }[]
  /** Rows' text in every column, in the fixed column order (all columns on); the first carries the long values. */
  rows(tag: string): { seed: Seed; cells: string[] }[]
  /** The words each card shows (decision 22), in order, for a seeded row. */
  card(seed: Seed, tag: string): string[]
  /** The card's words for a due date. */
  dueOn(date: string): string
  /** Creates an inactive item named after `id`, due on `due`, through the API with the page's session. */
  create(page: Page, id: string, due: string): Promise<{ id: number; name: string }>
}

const D = strings.domains

const DOMAINS: Entry = {
  path: '/domains',
  S: D,
  columns: domainList.COLUMNS,
  isSortable(id) {
    return domainList.isSortable(id as domainList.ColumnId)
  },
  prefsKey: domainList.LIST_PREFS_KEY,
  statsPath: '/api/domains/stats',
  names(tag) {
    return Object.fromEntries(SEEDED_LIST_DOMAINS.map((d) => [d.name, `${d.name}-${tag}.${d.suffix}`])) as Record<
      Seed,
      string
    >
  },
  narrow(tag) {
    // Registrar "List B <tag>": bravo (active) and echo (inactive).
    return { q: `List B ${tag}`, active: 'bravo', inactive: 'echo' }
  },
  searches(tag) {
    return [
      [`LABEL-${tag}`, ['foxtrot']],
      [`NS1.NORTH-${tag}`, ['alpha', 'echo']],
    ]
  },
  sorts: [
    // Monthly: echo 0.67, alpha 1.00, bravo 1.00 (tie by name), foxtrot 1.67; one_time (charlie), no rate (delta) last.
    { id: 'price', asc: ['echo', 'alpha', 'bravo', 'foxtrot', 'charlie', 'delta'], desc: ['foxtrot', 'alpha', 'bravo', 'echo', 'charlie', 'delta'] },
    // co.uk, com, com (tie by name), f…, net, org.
    { id: 'suffix', asc: ['delta', 'bravo', 'echo', 'foxtrot', 'charlie', 'alpha'], desc: ['alpha', 'charlie', 'foxtrot', 'bravo', 'echo', 'delta'] },
  ],
  rows(tag) {
    const f = SEEDED_LIST_DOMAINS[5]
    return [{
      seed: 'foxtrot',
      // name, registrar, price, expires, labels, flags, suffix, nameservers, ips, yearly, discount, owned since
      cells: [
        `${f.name}-${tag}.${f.suffix}`,
        `List C ${tag}`,
        priceText(f.price_cents, f.currency, f.term),
        SV.notSet,
        `label-${tag}-`.padEnd(63, 'l'),
        SV.inactive,
        f.suffix,
        `${f.nameservers[0]}-${tag}.example`,
        '',
        formatMoney(f.price_cents / 2, 'USD'),
        '',
        '',
      ],
    }]
  },
  card(seed, tag) {
    const d = SEEDED_LIST_DOMAINS[SEEDS.indexOf(seed)]
    const flags = [!d.active && SV.inactive, d.auto_renew && strings.price.autoRenew].filter((f) => f !== false)
    return [`${d.name}-${tag}.${d.suffix}`, `List ${d.registrar} ${tag}`, priceText(d.price_cents, d.currency, d.term), ...flags]
  },
  dueOn: D.expiresOn,
  async create(page, id, due) {
    const headers = await writeHeaders(page)
    const registrar = await page.request.post('/api/catalogs/providers', { data: { name: `Reg-${id}` }, headers })
    expect(registrar.status(), await registrar.text()).toBe(201)
    const data = {
      name: `own-${id}.example`,
      registrar_id: (await registrar.json()).id,
      price_cents: 1200,
      currency: 'USD',
      term: 'annual',
      next_due_date: due,
      active: false,
    }
    const res = await page.request.post('/api/domains', { data, headers })
    expect(res.status(), await res.text()).toBe(201)
    return res.json()
  },
}

const M = strings.misc

const MISC: Entry = {
  path: '/services',
  S: M,
  columns: miscList.COLUMNS,
  isSortable(id) {
    return miscList.isSortable(id as miscList.ColumnId)
  },
  prefsKey: miscList.LIST_PREFS_KEY,
  statsPath: '/api/misc/stats',
  names(tag) {
    return Object.fromEntries(SEEDED_LIST_MISC.map((m) => [m.name, `${m.name}-${tag}${m.suffix}`])) as Record<Seed, string>
  },
  narrow(tag) {
    // Provider "List A <tag>": charlie (active) and foxtrot (inactive).
    return { q: `List A ${tag}`, active: 'charlie', inactive: 'foxtrot' }
  },
  searches(tag) {
    return [
      [`LABEL-${tag}`, ['foxtrot']],
      [`List B ${tag}`, ['alpha']],
    ]
  },
  sorts: [
    // Monthly: foxtrot 2.00, bravo 4.00, alpha 5.00, echo 7.00; one_time (charlie), no rate (delta) last.
    { id: 'price', asc: ['foxtrot', 'bravo', 'alpha', 'echo', 'charlie', 'delta'], desc: ['echo', 'alpha', 'bravo', 'foxtrot', 'charlie', 'delta'] },
    // A (charlie, foxtrot), B, C; no provider (bravo, echo) last both ways.
    { id: 'provider', asc: ['charlie', 'foxtrot', 'alpha', 'delta', 'bravo', 'echo'], desc: ['delta', 'alpha', 'charlie', 'foxtrot', 'bravo', 'echo'] },
  ],
  rows(tag) {
    const [, b, , , , f] = SEEDED_LIST_MISC
    // name, provider, price, next due, labels, flags, ips, yearly, discount, owned since
    return [
      {
        seed: 'foxtrot',
        cells: [
          `${f.name}-${tag}${f.suffix}`,
          `List A ${tag}`,
          priceText(f.price_cents, f.currency, f.term),
          SV.notSet,
          `label-${tag}-`.padEnd(63, 'l'),
          SV.inactive,
          '',
          formatMoney(f.price_cents * 2, 'USD'),
          '',
          '',
        ],
      },
      {
        seed: 'bravo',
        cells: [`${b.name}-${tag}`, M.none, priceText(b.price_cents, b.currency, b.term), SV.notSet, '', '', '', formatMoney(b.price_cents, 'USD'), '', ''],
      },
    ]
  },
  card(seed, tag) {
    const m = SEEDED_LIST_MISC[SEEDS.indexOf(seed)]
    const flags = [!m.active && SV.inactive, m.auto_renew && strings.price.autoRenew].filter((f) => f !== false)
    const provider = m.provider ? `List ${m.provider} ${tag}` : M.none
    return [`${m.name}-${tag}${m.suffix}`, provider, priceText(m.price_cents, m.currency, m.term), ...flags]
  },
  dueOn: M.nextDueOn,
  async create(page, id, due) {
    // No provider, so the row and the card show "None".
    const data = { name: `own-${id}`, price_cents: 1200, currency: 'USD', term: 'annual', next_due_date: due, active: false }
    const res = await page.request.post('/api/misc', { data, headers: await writeHeaders(page) })
    expect(res.status(), await res.text()).toBe(201)
    return res.json()
  },
}

const ENTRIES = [DOMAINS, MISC]

function main(page: Page) {
  return page.locator('main#main')
}

/** Headers of a cookie write with the page's session; call after the page has loaded. */
async function writeHeaders(page: Page): Promise<Record<string, string>> {
  const session = await (await page.request.get('/api/auth/session')).json()
  return { 'X-CSRF-Token': session.csrf_token, Origin: new URL(page.url()).origin }
}

/** The run tag of the service datasets; read lazily, as setup writes the file. */
function serviceTag(): string {
  return (JSON.parse(readFileSync(SEEDED_SERVICE_LIST, 'utf8')) as { tag: string }).tag
}

type ShownStats = string[][]

for (const L of ENTRIES) {
  const { S, columns: COLUMNS } = L
  const label = Object.fromEntries(COLUMNS.map((c) => [c.id, c.label])) as Record<string, string>
  const FIRST = COLUMNS[0]
  const DUE = COLUMNS.find((c) => c.id === 'expires' || c.id === 'next_due')!
  const DEFAULT_LABELS = COLUMNS.filter((c) => c.defaultVisible).map((c) => c.label)
  const OPTIONAL = COLUMNS.filter((c) => !c.defaultVisible)

  function seeded() {
    const tag = serviceTag()
    const name = L.names(tag)
    return { tag, name, all: SEEDS.map((s) => name[s]) }
  }

  function handle(page: Page, column: string) {
    return main(page).getByRole('separator', { name: S.resizeColumn(column) })
  }

  function header(page: Page, column: string) {
    return main(page).getByRole('columnheader', { name: column, exact: true })
  }

  function headers(page: Page) {
    return main(page).getByRole('columnheader')
  }

  function tableFrame(page: Page) {
    return main(page).getByRole('region', { name: S.tableRegion })
  }

  function tab(page: Page, status: keyof typeof S.statuses, count: number) {
    return main(page).getByRole('tab', { name: `${S.statuses[status]} ${count}`, exact: true })
  }

  function searchBox(page: Page) {
    return main(page).getByRole('searchbox', { name: S.search })
  }

  /** The seeded names the table shows, in its order. */
  function tableNames(page: Page, tag: string) {
    return main(page).getByRole('table').getByRole('link', { name: new RegExp(tag) })
  }

  function sortButton(page: Page, column: string) {
    return header(page, column).getByRole('button', { name: column, exact: true })
  }

  function columnsButton(page: Page) {
    return main(page).getByRole('button', { name: S.columnsMenu, exact: true })
  }

  function columnItem(page: Page, column: string) {
    return page.getByRole('menu').getByRole('menuitemcheckbox', { name: column, exact: true })
  }

  function resetItem(page: Page) {
    return page.getByRole('menu').getByRole('menuitem', { name: S.resetColumns, exact: true })
  }

  /** Opens the list and waits for its requests: a reload that cuts one off is a page error on WebKit. */
  async function open(page: Page, query = '') {
    await page.goto(`${L.path}${query}`)
    await page.waitForLoadState('networkidle')
    await expect(searchBox(page)).toBeVisible()
  }

  async function reload(page: Page) {
    await page.reload()
    await page.waitForLoadState('networkidle')
    await expect(searchBox(page)).toBeVisible()
  }

  async function headerWidth(page: Page, column: string): Promise<number> {
    return (await header(page, column).boundingBox())!.width
  }

  /** Drags the handle by `dx` px with the mouse. */
  async function drag(page: Page, column: string, dx: number) {
    const box = (await handle(page, column).boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx / 2, y, { steps: 4 })
    await page.mouse.move(x + dx, y, { steps: 4 })
    await page.mouse.up()
  }

  /** Seeds the list preferences: every column on, at `widths` (default: each at the maximum). */
  function allColumns(page: Page, widths: Partial<Record<string, number>> = {}) {
    const prefs = {
      visible: COLUMNS.map((c) => c.id),
      widths: Object.fromEntries(COLUMNS.map((c) => [c.id, widths[c.id] ?? MAX_WIDTH])),
    }
    return page.addInitScript(
      ([key, value]) => window.localStorage.setItem(key, value),
      [L.prefsKey, JSON.stringify({ state: prefs, version: 0 })],
    )
  }

  /** The narrowest rendered column header, in px. */
  async function narrowestColumn(page: Page): Promise<number> {
    const widths = await headers(page).evaluateAll((ths) => ths.map((th) => th.getBoundingClientRect().width))
    return Math.min(...widths)
  }

  /** End in the open menu; WebKit now and then drops a key while the focus is still moving into it, so press until it
   * lands (End is idempotent). */
  async function pressEndToReset(page: Page) {
    await expect(async () => {
      await page.keyboard.press('End')
      await expect(resetItem(page)).toBeFocused({ timeout: 500 })
    }).toPass({ timeout: 5000 })
  }

  function stats(page: Page) {
    return main(page).getByRole('region', { name: S.stats.label }).locator('dl > div')
  }

  /** Each stat as `[label, value, note?]`, in order. */
  async function shownStats(page: Page): Promise<ShownStats> {
    return stats(page).evaluateAll((items) =>
      items.map((item) => [...item.querySelectorAll('dt, dd')].map((el) => el.textContent ?? '')),
    )
  }

  test.describe(L.path, () => {
    test.beforeEach(async ({ page }) => {
      // Wide enough that the default columns fit unscaled, so a px of drag is a px of width.
      await page.setViewportSize({ width: 1440, height: 900 })
    })

    // --- Resize -------------------------------------------------------------------------------------------------------

    test('a pointer drag widens a column, and the width survives a reload', async ({ page }) => {
      const column = COLUMNS[1]
      await open(page)
      const before = await headerWidth(page, column.label)
      await drag(page, column.label, 80)
      await expect(handle(page, column.label)).toHaveAttribute('aria-valuenow', String(column.width + 80))
      expect(await headerWidth(page, column.label)).toBeGreaterThan(before + 40)
      await reload(page)
      await expect(handle(page, column.label)).toHaveAttribute('aria-valuenow', String(column.width + 80))
    })

    test(`a drag stops at ${MIN_WIDTH} px, and the minimum survives a reload`, async ({ page }) => {
      const column = COLUMNS[3]
      await open(page)
      await drag(page, column.label, -400)
      await expect(handle(page, column.label)).toHaveAttribute('aria-valuenow', String(MIN_WIDTH))
      expect(Math.round(await headerWidth(page, column.label))).toBe(MIN_WIDTH)
      await reload(page)
      await expect(handle(page, column.label)).toHaveAttribute('aria-valuenow', String(MIN_WIDTH))
    })

    test('the handle is reached by Tab, announced as a separator with its value, and arrow keys resize by 8 / 32 px', async ({
      page,
    }) => {
      await open(page)
      // "New …" ends the toolbar.
      await main(page).getByRole('link', { name: S.new }).focus()
      await page.keyboard.press('Tab')
      const first = handle(page, FIRST.label)
      await expect(first).toBeFocused()
      await expect(first).toHaveAttribute('aria-orientation', 'vertical')
      await expect(first).toHaveAttribute('aria-valuenow', String(FIRST.width))
      await expect(first).toHaveAttribute('aria-valuemin', String(MIN_WIDTH))
      await expect(first).toHaveAttribute('aria-valuemax', String(MAX_WIDTH))

      for (const [key, px] of [
        ['ArrowRight', 8],
        ['Shift+ArrowRight', 40],
        ['ArrowLeft', 32],
        ['Shift+ArrowLeft', 0],
        ['Shift+ArrowLeft', -32],
      ] as const) {
        await page.keyboard.press(key)
        await expect(first, key).toHaveAttribute('aria-valuenow', String(FIRST.width + px))
      }
      await expectNoSeriousAxeViolations(page)
      await reload(page)
      await expect(handle(page, FIRST.label)).toHaveAttribute('aria-valuenow', String(FIRST.width - 32))
    })

    test('double-click on the handle resets the default width, and the reset survives a reload', async ({ page }) => {
      const price = COLUMNS.find((c) => c.id === 'price')!
      await open(page)
      const defaultWidth = await headerWidth(page, price.label)
      await drag(page, price.label, 60)
      await expect(handle(page, price.label)).toHaveAttribute('aria-valuenow', String(price.width + 60))
      await handle(page, price.label).dblclick()
      await expect(handle(page, price.label)).toHaveAttribute('aria-valuenow', String(price.width))
      expect(Math.round(await headerWidth(page, price.label))).toBe(Math.round(defaultWidth))
      await reload(page)
      await expect(handle(page, price.label)).toHaveAttribute('aria-valuenow', String(price.width))
    })

    test.describe('every column on and at its widest', () => {
      test.beforeEach(async ({ page }) => {
        await allColumns(page)
      })

      for (const width of [768, 1024, 1440]) {
        test(`${width}px: columns keep ${MIN_WIDTH} px, the page never scrolls sideways, long names and labels end in an ellipsis without a title`, async ({
          page,
        }) => {
          const { tag, name } = seeded()
          await page.setViewportSize({ width, height: 900 })
          await open(page, `?q=${tag}&status=all`)
          await expect(headers(page)).toHaveCount(COLUMNS.length)
          expect(await narrowestColumn(page)).toBeGreaterThanOrEqual(MIN_WIDTH)
          await expectNoHorizontalOverflow(page)
          // The frame scrolls exactly when the columns at their minimum don't fit.
          const frame = tableFrame(page)
          const { scrolls, room } = await frame.evaluate((el) => ({
            scrolls: el.scrollWidth > el.clientWidth,
            room: el.clientWidth,
          }))
          expect(scrolls, 'the frame scrolls sideways').toBe(COLUMNS.length * MIN_WIDTH > room)
          if (scrolls) await expect(frame).toHaveAttribute('tabindex', '0')

          const table = main(page).getByRole('table')
          const link = table.getByRole('link', { name: name.foxtrot, exact: true })
          const row = table.getByRole('row').filter({ has: page.getByRole('link', { name: name.foxtrot, exact: true }) })
          const labels = row.getByRole('cell').nth(COLUMNS.findIndex((c) => c.id === 'labels'))
          for (const cut of [link, labels]) {
            const clip = await cut.evaluate((el) => ({
              overflow: getComputedStyle(el).textOverflow,
              cut: el.scrollWidth > el.clientWidth,
            }))
            expect(clip).toEqual({ overflow: 'ellipsis', cut: true })
          }
          // Spec decision 20: the full value is on the detail page and in the cards, never in a tooltip.
          await expect(table.locator('[title]')).toHaveCount(0)
          if (width === 1440) await expectNoSeriousAxeViolations(page)
        })
      }
    })

    test('with every column on, each cell shows its value', async ({ page }) => {
      const { tag } = seeded()
      await allColumns(page, Object.fromEntries(COLUMNS.map((c) => [c.id, c.width])))
      await open(page, `?q=${tag}&status=all`)
      await expect(headers(page)).toHaveText(COLUMNS.map((c) => c.label))
      for (const { seed, cells } of L.rows(tag)) {
        const name = L.names(tag)[seed]
        const row = main(page).getByRole('table').getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) })
        await expect(row.getByRole('cell'), seed).toHaveText(cells)
      }
    })

    test('an inactive row shows under Inactive with its due date; its row link and its card below md open the detail page', async ({
      page,
    }) => {
      // Its own item, outside the read-only dataset, so the tests that count rows stay as they are.
      const id = Math.random().toString(36).slice(2, 10)
      const due = '2027-08-09'
      await open(page)
      const item = await L.create(page, id, due)
      const detailHeading = main(page).getByRole('heading', { level: 1, name: item.name })

      await open(page, `?q=${id}`)
      await expect(main(page).getByText(S.noMatches)).toBeVisible()
      await tab(page, 'inactive', 1).click()
      const link = main(page).getByRole('table').getByRole('link', { name: item.name, exact: true })
      const row = main(page).getByRole('row').filter({ has: page.getByRole('link', { name: item.name, exact: true }) })
      await expect(row.getByRole('cell')).toHaveText(
        COLUMNS.filter((c) => c.defaultVisible).map((c) => (c.id === FIRST.id ? item.name : c.id === DUE.id ? due : /.*/)),
      )
      await link.click()
      await expect(page).toHaveURL(new RegExp(`${L.path}/${item.id}$`))
      await expect(detailHeading).toBeVisible()
      await page.waitForLoadState('networkidle')

      await page.setViewportSize({ width: 390, height: 800 })
      await open(page, `?q=${id}&status=inactive`)
      const card = main(page).getByRole('link', { name: new RegExp(id) })
      await expect(card).toContainText(L.dueOn(due))
      await expect(card.getByRole('list', { name: SV.flags })).toContainText(SV.inactive)
      await card.click()
      await expect(page).toHaveURL(new RegExp(`${L.path}/${item.id}$`))
      await expect(detailHeading).toBeVisible()
      await page.waitForLoadState('networkidle')
    })

    test('at 768 px the default columns shrink to fit: a cut cell ends in an ellipsis with no title, and widening its column by keyboard shows the full text', async ({
      page,
    }) => {
      const { tag, name } = seeded()
      const [{ seed, cells }] = L.rows(tag)
      const price = COLUMNS.find((c) => c.id === 'price')!
      await page.setViewportSize({ width: 768, height: 900 })
      await open(page, `?q=${tag}&status=all`)
      const row = main(page).getByRole('table').getByRole('row').filter({ has: page.getByRole('link', { name: name[seed], exact: true }) })
      // Default columns come first, so the price's index among them is its index in the fixed order.
      const cell = row.getByRole('cell').nth(COLUMNS.indexOf(price))
      await expect(cell).toHaveText(cells[COLUMNS.indexOf(price)])
      function clip() {
        return cell.evaluate((el) => ({ cut: el.scrollWidth > el.clientWidth, overflow: getComputedStyle(el).textOverflow }))
      }
      expect(await clip()).toEqual({ cut: true, overflow: 'ellipsis' })
      await expect(main(page).getByRole('table').locator('[title]')).toHaveCount(0)
      await expectNoHorizontalOverflow(page)

      const priceHandle = handle(page, price.label)
      await priceHandle.focus()
      for (let px = price.width; (await clip()).cut; ) {
        expect(px, 'the full text fits below the maximum width').toBeLessThan(MAX_WIDTH)
        await page.keyboard.press('Shift+ArrowRight')
        px = Math.min(MAX_WIDTH, px + 32)
        await expect(priceHandle).toHaveAttribute('aria-valuenow', String(px))
      }
      await expect(cell).toHaveText(cells[COLUMNS.indexOf(price)])
      await expectNoHorizontalOverflow(page)
    })

    test(`768px, every column on, the rest at ${MIN_WIDTH} px: no column renders narrower, and the frame scrolls by keyboard only when the columns at ${MIN_WIDTH} px don't fit`, async ({
      page,
    }) => {
      // The first column at its widest: it takes the room the others leave at their minimum.
      await allColumns(page, Object.fromEntries(COLUMNS.map((c, i) => [c.id, i === 0 ? MAX_WIDTH : MIN_WIDTH])))
      await page.setViewportSize({ width: 768, height: 900 })
      await open(page)
      await expect(headers(page)).toHaveCount(COLUMNS.length)
      expect(await narrowestColumn(page)).toBeGreaterThanOrEqual(MIN_WIDTH)
      await expectNoHorizontalOverflow(page)

      const frame = tableFrame(page)
      const { scrollWidth, clientWidth } = await frame.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
      if (COLUMNS.length * MIN_WIDTH <= clientWidth) {
        // The spec's frame-scroll rule: the columns fit at their minimum, so nothing scrolls.
        expect(scrollWidth, 'frame scrollWidth').toBeLessThanOrEqual(clientWidth + 1)
        await expect(frame).not.toHaveAttribute('tabindex')
        await expectNoSeriousAxeViolations(page)
        return
      }

      // The frame is the next Tab stop after the toolbar, which ends with "New …".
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
      const { tag } = seeded()
      await allColumns(page, Object.fromEntries(COLUMNS.map((c) => [c.id, c.id === 'flags' ? MIN_WIDTH : c.width])))
      await page.setViewportSize({ width: 768, height: 900 })
      await open(page, `?q=${tag}&status=all`)
      const lists = main(page).getByRole('table').getByRole('list', { name: SV.flags })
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
              pastCell: Math.round(
                Math.max(box.right - cell.right, cell.left - box.left, box.bottom - cell.bottom, cell.top - box.top),
              ),
            }
          })
        }),
      )
      const shown = badges.filter((b) => b.shown)
      expect(shown.filter((b) => b.pastCell > 0), 'shown badges past their cell (px)').toEqual([])
      expect(shown.filter((b) => b.cut && !b.ellipsis), 'cut without an ellipsis').toEqual([])
      expect(shown.some((b) => b.cut), `at ${MIN_WIDTH} px some badge is cut`).toBe(true)
      // The full flags stay in the DOM text, so screen readers get them all.
      for (const text of [SV.inactive, strings.price.autoRenew]) expect(badges.map((b) => b.text)).toContain(text)
    })

    test(`768px, every column on at its default width: the columns fit at ${MIN_WIDTH} px, so the frame does not scroll and is not a Tab stop`, async ({
      page,
    }) => {
      await allColumns(page, Object.fromEntries(COLUMNS.map((c) => [c.id, c.width])))
      await page.setViewportSize({ width: 768, height: 900 })
      await open(page)
      await expect(headers(page)).toHaveCount(COLUMNS.length)
      const frame = tableFrame(page)
      const { scrollWidth, clientWidth } = await frame.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
      expect(COLUMNS.length * MIN_WIDTH).toBeLessThanOrEqual(clientWidth)
      expect(scrollWidth, 'frame scrollWidth').toBeLessThanOrEqual(clientWidth + 1)
      expect(await narrowestColumn(page)).toBeGreaterThanOrEqual(MIN_WIDTH)
      await expect(frame).not.toHaveAttribute('tabindex')
    })

    test('at 1440 px the default columns fit: the frame does not scroll and is not a Tab stop', async ({ page }) => {
      await open(page)
      const frame = tableFrame(page)
      expect(await frame.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await expect(frame).not.toHaveAttribute('tabindex')
    })

    // --- Tabs, search and sort, on the read-only dataset seeded by auth.setup.ts ---------------------------------------

    test('each tab shows its rows and count, the counts follow the search, and arrow keys move between tabs', async ({
      page,
    }) => {
      const { tag, name, all } = seeded()
      const narrow = L.narrow(tag)
      await open(page, `?q=${tag}`)
      // Active is the default tab.
      await expect(tab(page, 'active', 4)).toHaveAttribute('aria-selected', 'true')
      await expect(tab(page, 'all', 6)).toBeVisible()
      await expect(tab(page, 'inactive', 2)).toBeVisible()
      await expect(tableNames(page, tag)).toHaveText([name.alpha, name.bravo, name.charlie, name.delta])

      await tab(page, 'all', 6).click()
      await expect(page).toHaveURL(/[?&]status=all\b/)
      await expect(tableNames(page, tag)).toHaveText(all)

      await tab(page, 'inactive', 2).click()
      await expect(tableNames(page, tag)).toHaveText([name.echo, name.foxtrot])

      await searchBox(page).fill(narrow.q)
      await expect(tab(page, 'all', 2)).toBeVisible()
      await expect(tab(page, 'active', 1)).toBeVisible()
      await expect(tab(page, 'inactive', 1)).toHaveAttribute('aria-selected', 'true')
      await expect(tableNames(page, tag)).toHaveText([name[narrow.inactive]])
      await expectNoSeriousAxeViolations(page)

      await tab(page, 'inactive', 1).focus()
      await page.keyboard.press('ArrowLeft')
      await expect(tab(page, 'active', 1)).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(tab(page, 'active', 1)).toHaveAttribute('aria-selected', 'true')
      await expect(tableNames(page, tag)).toHaveText([name[narrow.active]])
    })

    test('search is case-insensitive over the search fields; a search with no match says so', async ({ page }) => {
      const { tag, name } = seeded()
      await open(page, '?status=all')
      for (const [q, rows] of L.searches(tag)) {
        await searchBox(page).fill(q.toUpperCase())
        await expect(tableNames(page, tag), q).toHaveText(rows.map((r) => name[r]))
      }
      const [first] = L.searches(tag)[0]
      await searchBox(page).fill(first.toUpperCase())
      await expect(page).toHaveURL(new RegExp(`[?&]q=${encodeURIComponent(first).replaceAll('.', '\\.')}`, 'i'))
      await searchBox(page).fill(`${tag}-nothing-matches`)
      await expect(main(page).getByText(S.noMatches)).toBeVisible()
      await expect(tab(page, 'all', 0)).toBeVisible()
      // Digits stay plain in the URL.
      await searchBox(page).fill('12345')
      await expect(page).toHaveURL(/[?&]q=12345(&|$)/)
    })

    test('below md the cards follow the tab, search and sort, show the card fields, wrap long names, and have 44 px tabs and search box', async ({
      page,
    }) => {
      const { tag, name } = seeded()
      await page.setViewportSize({ width: 390, height: 800 })
      await open(page, `?q=${tag}&status=inactive&sort=name&dir=desc`)
      await expect(main(page).getByRole('table')).toBeHidden()
      const cards = main(page).getByRole('link', { name: new RegExp(tag) })
      await expect(cards).toHaveCount(2)
      for (const [i, seed] of (['foxtrot', 'echo'] as const).entries()) {
        const card = cards.nth(i)
        for (const text of L.card(seed, tag)) await expect(card, `${seed}: ${text}`).toContainText(text)
        await expect(card.getByRole('list', { name: SV.flags }).getByRole('listitem')).toHaveText(L.card(seed, tag).slice(3))
      }
      // The long name wraps inside its card.
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 800 })
        expect(await cards.nth(0).evaluate((el) => el.scrollWidth <= el.clientWidth), `${width}px`).toBe(true)
        await expectNoHorizontalOverflow(page)
      }

      await searchBox(page).fill(`echo-${tag}`)
      await expect(cards).toHaveCount(1)
      await expect(cards).toContainText(name.echo)
      for (const target of [tab(page, 'all', 1), tab(page, 'active', 0), tab(page, 'inactive', 1), searchBox(page)]) {
        expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      }
      await expectNoHorizontalOverflow(page)
      await expectNoSeriousAxeViolations(page)
    })

    test('below md a card date never breaks across lines, however narrow the card', async ({ page }) => {
      // Its own dated item: the read-only dataset has no due dates.
      const id = Math.random().toString(36).slice(2, 10)
      await page.setViewportSize({ width: 320, height: 800 })
      await open(page)
      await L.create(page, id, '2028-02-10')
      await open(page, `?q=${id}&status=inactive`)
      const list = main(page).locator('ul').filter({ has: page.getByRole('link', { name: new RegExp(id) }) })
      await expect(list.getByRole('link').first()).toBeVisible()
      await expectNoHorizontalOverflow(page)
      // Narrowing the list in steps moves each line end across every date, so a break inside one shows at some width.
      const { seen, broken } = await list.evaluate((ul) => {
        const found = new Set<string>()
        let dates = 0
        for (let width = 400; width >= 120; width -= 2) {
          ul.style.width = `${width}px`
          const walker = document.createTreeWalker(ul, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            for (const m of (node.textContent ?? '').matchAll(/\d{4}-\d{2}-\d{2}/g)) {
              const range = document.createRange()
              range.setStart(node, m.index)
              range.setEnd(node, m.index + m[0].length)
              const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)))
              if (lines.size > 1) found.add(`${m[0]} at ${width}px`)
              dates++
            }
          }
        }
        ul.style.width = ''
        return { seen: dates, broken: [...found] }
      })
      expect(seen, 'card dates checked').toBeGreaterThan(0)
      expect(broken, 'dates broken across lines').toEqual([])
    })

    test('a scalar header click sorts asc then desc with aria-sort; Labels, IPs and list headers are not buttons', async ({
      page,
    }) => {
      const { tag, name, all } = seeded()
      await allColumns(page, Object.fromEntries(COLUMNS.map((c) => [c.id, c.width])))
      await open(page, `?q=${tag}&status=all`)
      for (const c of COLUMNS) {
        await expect(header(page, c.label).getByRole('button'), c.label).toHaveCount(L.isSortable(c.id) ? 1 : 0)
      }
      for (const id of ['labels', 'ips', 'flags']) expect(L.isSortable(id), id).toBe(false)
      await expect(main(page).locator('th[aria-sort]')).toHaveCount(0)

      for (const { id, asc, desc } of L.sorts) {
        await sortButton(page, label[id]).click()
        await expect(header(page, label[id])).toHaveAttribute('aria-sort', 'ascending')
        await expect(page).toHaveURL(new RegExp(`[?&]sort=${id}\\b`))
        await expect(tableNames(page, tag), `${id} asc`).toHaveText(asc.map((s) => name[s]))
        await sortButton(page, label[id]).click()
        await expect(header(page, label[id])).toHaveAttribute('aria-sort', 'descending')
        await expect(page).toHaveURL(/[?&]dir=desc\b/)
        await expect(tableNames(page, tag), `${id} desc`).toHaveText(desc.map((s) => name[s]))
      }

      // By keyboard: Enter, then Space.
      await sortButton(page, FIRST.label).focus()
      await page.keyboard.press('Enter')
      await expect(header(page, FIRST.label)).toHaveAttribute('aria-sort', 'ascending')
      await expect(main(page).locator('th[aria-sort]')).toHaveCount(1)
      await expect(tableNames(page, tag)).toHaveText(all)
      await page.keyboard.press('Space')
      await expect(header(page, FIRST.label)).toHaveAttribute('aria-sort', 'descending')
      await expect(tableNames(page, tag)).toHaveText([...all].reverse())
    })

    test('tab, search and sort survive a reload; Back steps through tabs and sorts, not keystrokes', async ({ page }) => {
      const { tag, name, all } = seeded()
      await open(page, `?q=${tag}`)
      await tab(page, 'all', 6).click()
      await sortButton(page, FIRST.label).click()
      await sortButton(page, FIRST.label).click()
      await expect(header(page, FIRST.label)).toHaveAttribute('aria-sort', 'descending')

      await reload(page)
      await expect(tab(page, 'all', 6)).toHaveAttribute('aria-selected', 'true')
      await expect(searchBox(page)).toHaveValue(tag)
      await expect(header(page, FIRST.label)).toHaveAttribute('aria-sort', 'descending')
      await expect(tableNames(page, tag)).toHaveText([...all].reverse())

      await page.goBack()
      await expect(header(page, FIRST.label)).toHaveAttribute('aria-sort', 'ascending')
      await page.goBack()
      await expect(main(page).locator('th[aria-sort]')).toHaveCount(0)
      await expect(tab(page, 'all', 6)).toHaveAttribute('aria-selected', 'true')
      await page.goBack()
      await expect(tab(page, 'active', 4)).toHaveAttribute('aria-selected', 'true')

      // Typing replaces the entry: Back from a typed search returns to the tab before it.
      await tab(page, 'inactive', 2).click()
      await searchBox(page).clear()
      await searchBox(page).pressSequentially(`echo-${tag}`)
      await expect(tableNames(page, tag)).toHaveText([name.echo])
      await page.goBack()
      await expect(tab(page, 'active', 4)).toHaveAttribute('aria-selected', 'true')
      await expect(searchBox(page)).toHaveValue(tag)
    })

    test('garbage parameters show the defaults', async ({ page }) => {
      const { tag, name } = seeded()
      await open(page, `?status=nope&sort=labels&dir=up&q=${tag}`)
      await expect(tab(page, 'active', 4)).toHaveAttribute('aria-selected', 'true')
      await expect(main(page).locator('th[aria-sort]')).toHaveCount(0)
      await expect(tableNames(page, tag)).toHaveText([name.alpha, name.bravo, name.charlie, name.delta])
    })

    test('a direction without a valid sort column is dropped from the URL', async ({ page }) => {
      await open(page, '?status=ALL&sort=labels&dir=desc')
      await expect.poll(() => new URL(page.url()).search).toBe('')
      await expect(main(page).locator('th[aria-sort]')).toHaveCount(0)
    })

    // --- Column chooser ------------------------------------------------------------------------------------------------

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
      // The first column is always on.
      await expect(columnItem(page, FIRST.label)).toHaveAttribute('aria-disabled', 'true')

      // Turned on in reverse order, still shown in the fixed order; the menu stays open between choices.
      const [firstOptional, lastOptional] = [OPTIONAL[0], OPTIONAL.at(-1)!]
      await columnItem(page, lastOptional.label).click()
      await columnItem(page, firstOptional.label).click()
      await columnItem(page, label.labels).click()
      await expect(columnItem(page, firstOptional.label)).toHaveAttribute('aria-checked', 'true')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toBeHidden()
      const chosen = COLUMNS.filter(
        (c) => (c.defaultVisible && c.id !== 'labels') || c === firstOptional || c === lastOptional,
      ).map((c) => c.label)
      await expect(headers(page)).toHaveText(chosen)

      await reload(page)
      await expect(headers(page)).toHaveText(chosen)
      await columnsButton(page).click()
      await expect(columnItem(page, label.labels)).toHaveAttribute('aria-checked', 'false')
      await expect(columnItem(page, lastOptional.label)).toHaveAttribute('aria-checked', 'true')
    })

    test('Reset restores the default columns and widths, and survives a reload', async ({ page }) => {
      const { tag } = seeded()
      await open(page, `?q=${tag}`)
      await handle(page, FIRST.label).focus()
      await page.keyboard.press('Shift+ArrowRight')
      await expect(handle(page, FIRST.label)).toHaveAttribute('aria-valuenow', String(FIRST.width + 32))
      await columnsButton(page).click()
      await columnItem(page, OPTIONAL[0].label).click()
      await columnItem(page, COLUMNS[1].label).click()
      await page.keyboard.press('Escape')
      await expect(headers(page)).toHaveText(
        COLUMNS.filter((c) => (c.defaultVisible && c !== COLUMNS[1]) || c === OPTIONAL[0]).map((c) => c.label),
      )

      await columnsButton(page).click()
      await resetItem(page).click()
      await expect(page.getByRole('menu')).toBeHidden()
      await expect(headers(page)).toHaveText(DEFAULT_LABELS)
      await expect(handle(page, FIRST.label)).toHaveAttribute('aria-valuenow', String(FIRST.width))

      await reload(page)
      await expect(headers(page)).toHaveText(DEFAULT_LABELS)
      await expect(handle(page, FIRST.label)).toHaveAttribute('aria-valuenow', String(FIRST.width))
    })

    test('the toolbar runs tabs, search, Columns, New in Tab order; the menu works by keyboard and is axe clean open', async ({
      page,
      browserName,
    }) => {
      const { tag } = seeded()
      const last = COLUMNS.at(-1)!
      await open(page, `?q=${tag}`)
      await searchBox(page).focus()
      // WebKit only moves Tab to links and buttons with Option+Tab (its default "Tab highlights" setting is off).
      const tabKey = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
      await page.keyboard.press(tabKey)
      await expect(columnsButton(page)).toBeFocused()
      await page.keyboard.press(tabKey)
      await expect(main(page).getByRole('link', { name: S.new })).toBeFocused()
      await page.keyboard.press(tabKey)
      await expect(handle(page, FIRST.label)).toBeFocused()

      await columnsButton(page).focus()
      await page.keyboard.press('Enter')
      await expect(page.getByRole('menu')).toBeVisible()
      await settled(page)
      await expectNoSeriousAxeViolations(page)
      // End reaches Reset; one up is the last column.
      await pressEndToReset(page)
      await page.keyboard.press('ArrowUp')
      await expect(columnItem(page, last.label)).toBeFocused()
      await page.keyboard.press('Space')
      await expect(columnItem(page, last.label)).toHaveAttribute('aria-checked', 'true')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toBeHidden()
      await expect(columnsButton(page)).toBeFocused()
      await expect(headers(page)).toHaveText([...DEFAULT_LABELS, last.label])

      // Enter on Reset closes the menu and restores the defaults.
      await page.keyboard.press('Enter')
      await expect(page.getByRole('menu')).toBeVisible()
      await settled(page)
      await pressEndToReset(page)
      await page.keyboard.press('Enter')
      await expect(page.getByRole('menu')).toBeHidden()
      await expect(headers(page)).toHaveText(DEFAULT_LABELS)
    })

    test('below md the column choice leaves the cards alone; Columns and its items are 44 px targets', async ({ page }) => {
      const { tag } = seeded()
      await page.setViewportSize({ width: 390, height: 800 })
      await open(page, `?q=${tag}&status=all`)
      const cards = main(page).getByRole('link', { name: new RegExp(tag) })
      await expect(cards).toHaveCount(6)
      const before = await cards.allTextContents()

      await allColumns(page)
      for (const width of [320, 360, 390]) {
        await page.setViewportSize({ width, height: 800 })
        await open(page, `?q=${tag}&status=all`)
        await expect(main(page).getByRole('table')).toBeHidden()
        expect(await cards.allTextContents(), `${width}px`).toEqual(before)
        await expectNoHorizontalOverflow(page)
      }

      await page.setViewportSize({ width: 360, height: 800 })
      await open(page, `?q=${tag}&status=all`)
      const box = (await columnsButton(page).boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(box.width).toBeGreaterThanOrEqual(44)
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

    // --- Stat row ------------------------------------------------------------------------------------------------------

    type Stats = {
      total: number
      active: number
      monthly_cents: number
      yearly_cents: number
      currency: string
      not_converted: number
    }

    /** What the stat row should show for a stats body. */
    function expectedStats(s: Stats): ShownStats {
      const note = s.not_converted > 0 ? [T.notConverted(s.not_converted)] : []
      return [
        [T.total, String(s.total)],
        [T.active, String(s.active)],
        [T.monthly, formatMoney(s.monthly_cents, s.currency), ...note],
        [T.yearly, formatMoney(s.yearly_cents, s.currency), ...note],
      ]
    }

    test(`the stat row shows Total, Active, Monthly and Yearly as GET ${L.statsPath} has them`, async ({ page }) => {
      await open(page)
      // Other tests write in parallel: read both until one pair agrees, reloading the page between tries.
      let last: Stats | undefined
      await expect
        .poll(
          async () => {
            last = (await (await page.request.get(L.statsPath)).json()) as Stats
            const shown = await shownStats(page)
            if (JSON.stringify(shown) === JSON.stringify(expectedStats(last))) return 'equal'
            await reload(page)
            return { shown, api: last }
          },
          { timeout: 15_000 },
        )
        .toBe('equal')
      // The shared dataset's delta is active and has no rate: the note is shown.
      expect(last!.not_converted).toBeGreaterThan(0)
    })

    test('the not-converted note sits under Monthly and Yearly only, and only when items are left out', async ({ page }) => {
      let notConverted = 3
      await page.route(L.statsPath, (route) =>
        route.fulfill({
          json: {
            total: 12,
            active: 9,
            monthly_cents: 123456,
            yearly_cents: 1481472,
            currency: 'EUR',
            not_converted: notConverted,
          },
        }),
      )
      await open(page)
      await expect.poll(() => shownStats(page)).toEqual([
        [T.total, '12'],
        [T.active, '9'],
        [T.monthly, '€1,234.56', '3 not converted'],
        [T.yearly, '€14,814.72', '3 not converted'],
      ])

      notConverted = 0
      await reload(page)
      await expect.poll(() => shownStats(page)).toEqual([
        [T.total, '12'],
        [T.active, '9'],
        [T.monthly, '€1,234.56'],
        [T.yearly, '€14,814.72'],
      ])
    })

    test('the stat row sits above the toolbar with 2 per row below lg and 4 from lg', async ({ page }) => {
      await open(page)
      await expect(stats(page)).toHaveCount(4)
      for (const [width, perRow] of [
        [320, 2],
        [390, 2],
        [768, 2],
        [1024, 4],
        [1440, 4],
      ]) {
        await page.setViewportSize({ width, height: 900 })
        const tops = await stats(page).evaluateAll((items) => items.map((el) => Math.round(el.getBoundingClientRect().top)))
        expect(tops.filter((top) => top === tops[0]).length, `${width}px: ${tops.join(', ')}`).toBe(perRow)
        const rowBottom = Math.max(
          ...(await stats(page).evaluateAll((items) => items.map((el) => el.getBoundingClientRect().bottom))),
        )
        const tabs = (await main(page).getByRole('tablist', { name: S.statusTabs }).boundingBox())!
        expect(rowBottom, `${width}px: above the tabs`).toBeLessThanOrEqual(tabs.y)
        await expectNoHorizontalOverflow(page)
      }
    })

    test.describe('a failed stats request', () => {
      test.use({ allowedConsoleErrors: [{ text: failedResource('500'), path: L.statsPath }] })

      test(`when GET ${L.statsPath} fails, an inline alert takes the stat row's place`, async ({ page }) => {
        await page.route(L.statsPath, (route) => route.fulfill({ status: 500, json: { error: 'internal server error' } }))
        await open(page)
        const region = main(page).getByRole('region', { name: S.stats.label })
        // Retries on 5xx take ~3 s before the query gives up.
        await expect(region.getByRole('alert')).toHaveText(S.stats.loadFailed, { timeout: 15_000 })
        await expect(stats(page)).toHaveCount(0)
        await expectNoSeriousAxeViolations(page)
      })
    })
  })
}
