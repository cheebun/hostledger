import type { Locator, Page } from '@playwright/test'
import { strings } from '../src/strings'
import {
  expect,
  expectNoHorizontalOverflow,
  expectNoSeriousAxeViolations,
  failedResource,
  settled,
  test,
} from './fixtures'

// Every test seeds or creates its own uniquely named entries, so they can share the core's database in parallel.
test.describe.configure({ mode: 'parallel' })

const S = strings.servers
const E = S.errors
const P = strings.picker
const uid = () => Math.random().toString(36).slice(2, 8)
const main = (page: Page) => page.locator('main#main')
const options = (page: Page) => page.getByRole('listbox').getByRole('option')

/** Opens the list and waits for its requests: a reload that cuts one off is a page error on WebKit. */
async function openList(page: Page) {
  await page.goto('/servers')
  await page.waitForLoadState('networkidle')
}

/** Opens the new-server form and waits for its requests, like `openList`: tests reload or navigate after it. */
async function openNew(page: Page) {
  await page.goto('/servers/new')
  await expect(main(page).getByRole('heading', { level: 1, name: S.new })).toBeVisible()
  await page.waitForLoadState('networkidle')
}

/** Headers of a cookie write with the page's session; call after the page has loaded. */
async function writeHeaders(page: Page): Promise<Record<string, string>> {
  const session = await (await page.request.get('/api/auth/session')).json()
  return { 'X-CSRF-Token': session.csrf_token, Origin: new URL(page.url()).origin }
}

/** Creates a catalog entry through the API with the page's session; call after the page has loaded. */
async function seed(page: Page, kind: string, name: string): Promise<{ id: number; name: string }> {
  const res = await page.request.post(`/api/catalogs/${kind}`, { data: { name }, headers: await writeHeaders(page) })
  expect(res.status(), await res.text()).toBe(201)
  return res.json()
}

type Saved = Record<string, unknown> & { id: number }

/** Creates a server with fresh provider, location and OS entries through the API; `body` adds or overrides fields. */
async function seedServer(page: Page, body: Record<string, unknown> = {}): Promise<Saved> {
  const id = uid()
  const provider = await seed(page, 'providers', `Prov-${id}`)
  const location = await seed(page, 'locations', `Loc-${id}`)
  const os = await seed(page, 'os', `OS-${id}`)
  const res = await page.request.post('/api/servers', {
    data: {
      hostname: `seed-${id}`,
      provider_id: provider.id,
      location_id: location.id,
      os_id: os.id,
      price_cents: 1000,
      currency: 'USD',
      term: 'monthly',
      ...body,
    },
    headers: await writeHeaders(page),
  })
  expect(res.status(), await res.text()).toBe(201)
  return res.json()
}

async function readServer(page: Page, id: number): Promise<Saved> {
  const res = await page.request.get(`/api/servers/${id}`)
  expect(res.status()).toBe(200)
  return res.json()
}

async function catalogNames(page: Page, kind: string): Promise<string[]> {
  const res = await page.request.get(`/api/catalogs/${kind}`)
  return ((await res.json()) as { name: string }[]).map((e) => e.name)
}

test('the servers page links to the new-server page', async ({ page }) => {
  await page.goto('/servers')
  await main(page).getByRole('link', { name: S.new }).click()
  await expect(page).toHaveURL(/\/servers\/new$/)
  await expect(main(page).getByRole('heading', { level: 1, name: S.new })).toBeVisible()
  await expect(main(page).getByRole('heading', { level: 2, name: S.sections.server })).toBeVisible()
  await expect(main(page).getByLabel(S.hostname, { exact: true })).toBeVisible()

  // Cancel goes back where the user came from.
  await main(page).getByRole('button', { name: S.cancel }).click()
  await expect(page).toHaveURL(/\/servers$/)
})

test.describe('desktop', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
  })
  /** The picker's button: named by its label, then the current choice. */
  const picker = (page: Page, label: string) => main(page).getByRole('combobox', { name: new RegExp(`^${label}\\b`) })
  const search = (page: Page, label: string) => page.getByRole('combobox', { name: P.search(label), exact: true })

  test('create-in-place selects the new entry and stores it once', async ({ page }) => {
    const name = `Prov-${uid()}`
    await openNew(page)
    const provider = picker(page, S.provider)
    await expect(provider).toContainText(P.choose)
    await provider.click()
    await expect(search(page, S.provider)).toBeFocused()
    await search(page, S.provider).fill(name)
    await expect(options(page)).toHaveText([P.create(name)])
    await options(page).first().click()
    await expect(provider).toContainText(name)
    await expect(provider).toBeFocused()
    await expect(main(page).getByRole('status').filter({ hasText: P.created(name) })).toBeVisible()
    await expect.poll(() => catalogNames(page, 'providers')).toContain(name)

    // The new entry is now an ordinary option; typing it in another case offers no create.
    await provider.click()
    await search(page, S.provider).fill(name.toUpperCase())
    await expect(options(page)).toHaveText([name])
  })

  test('typing filters case-insensitively; Create is offered unless the exact name exists', async ({ page }) => {
    const id = uid()
    const [a, b] = [`Frankfurt-${id}`, `Falkenstein-${id}`]
    await openNew(page)
    await seed(page, 'locations', a)
    await seed(page, 'locations', b)
    await page.reload()
    const location = picker(page, S.location)
    await location.click()
    const box = search(page, S.location)

    await box.fill(id.toUpperCase())
    await expect(options(page)).toHaveText([b, a, P.create(id.toUpperCase())])
    await box.fill(`FRANKFURT-${id.toUpperCase()}`)
    await expect(options(page)).toHaveText([a])
    await box.fill(`Nowhere-${id}`)
    await expect(options(page)).toHaveText([P.create(`Nowhere-${id}`)])
    await options(page).first().click()
    await expect(location).toContainText(`Nowhere-${id}`)
  })

  test('multi-select adds and removes labels, creating one in place', async ({ page }) => {
    const id = uid()
    const [seeded, fresh] = [`prod-${id}`, `backup-${id}`]
    await openNew(page)
    await seed(page, 'labels', seeded)
    await page.reload()
    const labels = picker(page, S.labels)
    await expect(labels).toContainText(P.none)
    await labels.click()
    const box = search(page, S.labels)

    await box.fill(`PROD-${id}`)
    await options(page).filter({ hasText: seeded }).click()
    await box.fill(fresh)
    await expect(options(page)).toHaveText([P.create(fresh)])
    await options(page).first().click()
    await expect.poll(() => catalogNames(page, 'labels')).toContain(fresh)
    // Several picks in one go: the popup stays open.
    await expect(box).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(labels).toContainText(`${seeded}, ${fresh}`)

    await labels.click()
    await box.fill(seeded)
    await expect(options(page).filter({ hasText: seeded })).toHaveAttribute('aria-selected', 'true')
    await options(page).filter({ hasText: seeded }).click()
    await page.keyboard.press('Escape')
    await expect(labels).toContainText(fresh)
    await expect(labels).not.toContainText(seeded)
  })

  test('works with the keyboard only', async ({ page }) => {
    const id = uid()
    const existing = `Hetzner-${id}`
    const created = `Vultr-${id}`
    const label = `edge-${id}`
    await openNew(page)
    await seed(page, 'providers', existing)
    await page.reload()

    await main(page).getByLabel(S.hostname, { exact: true }).focus()
    await page.keyboard.type('web-1')
    await page.keyboard.press('Tab')
    await expect(main(page).getByLabel(S.plan, { exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    const provider = picker(page, S.provider)
    await expect(provider).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(search(page, S.provider)).toBeFocused()
    await page.keyboard.type(`hetzner-${id}`)
    await expect(options(page)).toHaveText([existing])
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(provider).toContainText(existing)
    await expect(provider).toBeFocused()

    await page.keyboard.press('Tab')
    const location = picker(page, S.location)
    await expect(location).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(search(page, S.location)).toBeFocused()
    await page.keyboard.type(created)
    await expect(options(page)).toHaveText([P.create(created)])
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(location).toContainText(created)
    await expect(location).toBeFocused()

    // Escape closes without choosing.
    await page.keyboard.press('Tab')
    const os = picker(page, S.os)
    await expect(os).toBeFocused()
    await page.keyboard.press('Enter')
    // The popup, not its list: the list is empty while no OS entry exists yet.
    const osPopup = page.getByRole('dialog', { name: S.os })
    await expect(osPopup).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(osPopup).toBeHidden()
    await expect(os).toBeFocused()
    await expect(os).toContainText(P.choose)

    // Tab walks the sections in the spec's order, from the OS picker to the labels picker.
    const labels = picker(page, S.labels)
    const seen: string[] = []
    for (let i = 0; i < 80 && !(await labels.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab')
      const section = await page.evaluate(
        () => document.activeElement?.closest('section')?.querySelector('h2')?.textContent ?? '',
      )
      if (seen.at(-1) !== section) seen.push(section)
    }
    expect(seen).toEqual([S.sections.server, S.sections.specs, S.sections.price, S.sections.status, S.sections.more])
    await expect(labels).toBeFocused()
    for (const expected of [label, P.none]) {
      await page.keyboard.press('Enter')
      await expect(search(page, S.labels)).toBeFocused()
      await page.keyboard.type(label)
      await expect(options(page)).toHaveCount(1)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Escape')
      await expect(labels).toBeFocused()
      await expect(labels).toContainText(expected)
    }
  })

  test.describe('a refused create', () => {
    // The core answers 422 for a 65-character name, which the browser logs as a failed resource.
    test.use({ allowedConsoleErrors: [{ text: failedResource('422'), path: '/api/catalogs/providers' }] })

    test('says why and keeps the choice empty', async ({ page }) => {
      const name = `${'x'.repeat(59)}-${uid()}`
      await openNew(page)
      const provider = picker(page, S.provider)
      await provider.click()
      await search(page, S.provider).fill(name)
      await options(page).first().click()
      await expect(
        main(page).getByRole('status').filter({ hasText: P.createRefused(name, 'must be at most 64 characters') }),
      ).toBeVisible()
      await expect(provider).toContainText(P.choose)
      expect(await catalogNames(page, 'providers')).not.toContain(name)
    })
  })

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the open popup is axe clean in ${colorScheme}, with no overflow and 44 px options`, async ({ page }) => {
      await page.emulateMedia({ colorScheme })
      await openNew(page)
      await seed(page, 'os', `Debian 13 ${uid()}`)
      await page.reload()
      await picker(page, S.os).click()
      await expect(options(page).first()).toBeVisible()
      await settled(page)
      for (const h of await options(page).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) {
        expect(h).toBeGreaterThanOrEqual(44)
      }
      await expectNoHorizontalOverflow(page)
      await expectNoSeriousAxeViolations(page)
    })
  }
})

test.describe('the server form', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
  })
  const picker = (page: Page, label: string) => main(page).getByRole('combobox', { name: new RegExp(`^${label}\\b`) })
  const field = (page: Page, label: string) => main(page).getByLabel(label, { exact: true })
  // By role: the Price section is labelled "Price" too.
  const amount = (page: Page) => main(page).getByRole('textbox', { name: strings.price.amount, exact: true })
  const flag = (page: Page, label: string) => main(page).getByRole('switch', { name: label, exact: true })
  const disk = (page: Page, n: number) => main(page).getByRole('group', { name: S.disk(n), exact: true })
  const chips = (page: Page) => main(page).getByRole('list', { name: S.ips }).getByRole('listitem')

  /** Picks `name` in a picker; `create` picks the `Create "<name>"` option. Closes a multi picker afterwards. */
  async function pick(page: Page, label: string, name: string, create = false) {
    await picker(page, label).click()
    await page.getByRole('combobox', { name: P.search(label), exact: true }).fill(name)
    await page.getByRole('option', { name: create ? P.create(name) : name, exact: true }).click()
    if (label === S.labels) await page.keyboard.press('Escape')
    await expect(picker(page, label)).toContainText(name)
  }

  async function choose(page: Page, select: Locator, option: string) {
    await select.click()
    await page.getByRole('option', { name: option, exact: true }).click()
    await expect(select).toContainText(option)
  }

  /** Fills every required field, picking fresh catalog entries; call on the new-server page. */
  async function fillRequired(page: Page) {
    const id = uid()
    const entries = [
      [S.provider, await seed(page, 'providers', `Prov-${id}`)],
      [S.location, await seed(page, 'locations', `Loc-${id}`)],
      [S.os, await seed(page, 'os', `OS-${id}`)],
    ] as const
    await page.reload()
    await field(page, S.hostname).fill(`host-${id}`)
    for (const [label, entry] of entries) await pick(page, label, entry.name)
    await amount(page).fill('5')
  }

  /** Contrast of an element's background with what is painted behind it, as WCAG computes it. */
  const backgroundContrast = (el: Element) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const layers: string[] = []
    for (let n = el.parentElement; n; n = n.parentElement) layers.unshift(getComputedStyle(n).backgroundColor)
    const luminance = (colors: string[]) => {
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, 1, 1)
      for (const c of colors) {
        ctx.fillStyle = c
        ctx.fillRect(0, 0, 1, 1)
      }
      const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => {
        const c = v / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [a, b] = [luminance(layers), luminance([...layers, getComputedStyle(el).backgroundColor])]
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  }

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`off and on switches stand out from the page by at least 3:1 (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme })
      await openNew(page)
      if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
      const [off, on] = [flag(page, S.transferrable), flag(page, S.active)]
      await expect(off).not.toBeChecked()
      await expect(on).toBeChecked()
      for (const [state, control] of [
        ['off', off],
        ['on', on],
      ] as const) {
        const ratio = await control.evaluate(backgroundContrast)
        expect(ratio, `${colorScheme} ${state}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(3)
      }
    })
  }

  test('an empty Save shows every required message at once and focuses Hostname', async ({ page }) => {
    await openNew(page)
    const posts: string[] = []
    page.on('request', (r) => r.method() === 'POST' && posts.push(r.url()))
    await main(page).getByRole('button', { name: S.save }).click()
    await expect(field(page, S.hostname)).toBeFocused()
    await expect(field(page, S.hostname)).toHaveAccessibleDescription(E.required.hostname)
    for (const [label, message] of [
      [S.provider, E.required.provider],
      [S.location, E.required.location],
      [S.os, E.required.os],
    ]) {
      await expect(picker(page, label)).toHaveAttribute('aria-invalid', 'true')
      await expect(picker(page, label)).toHaveAccessibleDescription(message)
    }
    await expect(amount(page)).toHaveAccessibleDescription(strings.price.amountErrors.required)
    await expect(main(page).locator('[aria-invalid="true"]')).toHaveCount(5)
    expect(posts).toEqual([])
  })

  test('a location and an OS created in the picker are selected and saved with the server', async ({ page }) => {
    const id = uid()
    const [location, os] = [`Loc-new-${id}`, `OS-new-${id}`]
    await openNew(page)
    const provider = await seed(page, 'providers', `Prov-${id}`)
    await page.reload()
    await field(page, S.hostname).fill(`made-${id}`)
    await pick(page, S.provider, provider.name)
    await pick(page, S.location, location, true)
    await expect(picker(page, S.location)).toBeFocused()
    await pick(page, S.os, os, true)
    await expect(picker(page, S.os)).toBeFocused()
    await amount(page).fill('3')

    await main(page).getByRole('button', { name: S.save }).click()
    await expect(page).toHaveURL(/\/servers\/\d+$/)
    const saved = await readServer(page, Number(new URL(page.url()).pathname.split('/').at(-1)))
    expect(saved).toMatchObject({ hostname: `made-${id}`, location: { name: location }, os: { name: os } })
    // Stored once each, under the names typed.
    expect((await catalogNames(page, 'locations')).filter((n) => n === location)).toHaveLength(1)
    expect((await catalogNames(page, 'os')).filter((n) => n === os)).toHaveLength(1)
  })

  test('Remove disk moves focus to the next row, else the previous row, else Add disk', async ({ page }) => {
    await openNew(page)
    const add = main(page).getByRole('button', { name: S.addDisk })
    const remove = (n: number) => main(page).getByRole('button', { name: S.removeDisk(n), exact: true })
    for (const size of ['1', '2', '3']) {
      await add.click()
      await page.keyboard.type(size)
    }
    await remove(2).click()
    await expect(disk(page, 3)).toHaveCount(0)
    await expect(disk(page, 2).getByLabel(S.diskSize, { exact: true })).toHaveValue('3')
    await expect(remove(2)).toBeFocused()
    await remove(2).click()
    await expect(remove(1)).toBeFocused()
    await remove(1).click()
    await expect(add).toBeFocused()
  })

  test('creates a server with every section and saves it in one request', async ({ page }) => {
    const id = uid()
    await openNew(page)
    const location = await seed(page, 'locations', `Loc-${id}`)
    const os = await seed(page, 'os', `Debian-${id}`)
    await page.reload()
    await expect(field(page, S.initialAmount)).toHaveCount(0)
    await expect(main(page).getByRole('button', { name: S.changeInitial })).toHaveCount(0)

    await field(page, S.hostname).fill(`web-${id}`)
    await field(page, S.plan).fill('VPS L')
    await pick(page, S.provider, `Prov-${id}`, true)
    await pick(page, S.location, location.name)
    await pick(page, S.os, os.name)
    await choose(page, main(page).getByRole('combobox', { name: S.virt, exact: true }), S.virts.lxc)

    await field(page, S.cpuCores).fill('4')
    await field(page, S.cpuModel).fill('AMD EPYC 7543')
    await field(page, S.ram).fill('8')
    await expect(main(page).getByText(S.noDisks)).toBeVisible()
    await main(page).getByRole('button', { name: S.addDisk }).click()
    await expect(disk(page, 1).getByLabel(S.diskSize, { exact: true })).toBeFocused()
    await disk(page, 1).getByLabel(S.diskSize, { exact: true }).fill('100')
    await choose(page, disk(page, 1).getByRole('combobox', { name: S.media, exact: true }), S.medias.nvme)
    await main(page).getByRole('button', { name: S.addDisk }).click()
    // A new row repeats the last row's unit and media.
    await expect(disk(page, 2).getByRole('combobox', { name: S.media, exact: true })).toContainText(S.medias.nvme)
    await disk(page, 2).getByLabel(S.diskSize, { exact: true }).fill('2')
    await choose(page, disk(page, 2).getByRole('combobox', { name: S.diskUnit, exact: true }), 'TB')
    await choose(page, disk(page, 2).getByRole('combobox', { name: S.media, exact: true }), S.medias.hdd)
    await expect(field(page, S.bandwidth)).toHaveAttribute('placeholder', S.unlimited)
    await field(page, S.bandwidth).fill('2')
    await field(page, S.portSpeed).fill('1000')
    await choose(page, main(page).getByRole('combobox', { name: S.networkType, exact: true }), S.networkTypes.dual)

    await amount(page).fill('12.50')
    await field(page, S.nextDue).fill('2027-01-15')
    await main(page).getByRole('switch', { name: strings.price.autoRenew }).click()

    await expect(flag(page, S.active)).toBeChecked()
    await expect(flag(page, S.keep)).toBeChecked()
    await flag(page, S.flash).click()
    await flag(page, S.transferrable).click()
    await field(page, S.ownedSince).fill('2025-06-01')
    await flag(page, S.showPublic).click()

    await pick(page, S.labels, `edge-${id}`, true)
    const ip = field(page, S.ipInput)
    await ip.fill('2001:DB8:0::1')
    await ip.press('Enter')
    await ip.fill('203.0.113.4')
    await main(page).getByRole('button', { name: S.addIp }).click()
    await expect(chips(page)).toHaveText(['2001:db8::1', '203.0.113.4'])
    // Checked on Add: a duplicate in another spelling is refused and nothing is submitted.
    await ip.fill('2001:db8:0:0::1')
    await ip.press('Enter')
    await expect(ip).toHaveAttribute('aria-invalid', 'true')
    await expect(main(page).getByText(S.errors.ipDuplicate)).toBeVisible()
    await expect(page).toHaveURL(/\/servers\/new$/)
    await ip.fill('')
    await field(page, S.notes).fill('line one\nline two')

    await main(page).getByRole('button', { name: S.save }).click()
    await expect(page).toHaveURL(/\/servers\/\d+$/)
    const saved = await readServer(page, Number(new URL(page.url()).pathname.split('/').at(-1)))
    expect(saved).toMatchObject({
      hostname: `web-${id}`,
      plan: 'VPS L',
      provider: { name: `Prov-${id}` },
      location: { id: location.id, name: location.name },
      os: { id: os.id, name: os.name },
      virt: 'lxc',
      cpu_cores: 4,
      cpu_model: 'AMD EPYC 7543',
      ram_mb: 8 * 1024,
      disks: [
        { size_mb: 100 * 1024, media: 'nvme' },
        { size_mb: 2 * 1024 * 1024, media: 'hdd' },
      ],
      bandwidth_mb: 2 * 1024 * 1024,
      port_speed_mbps: 1000,
      network_type: 'dual',
      price_cents: 1250,
      currency: 'USD',
      term: 'monthly',
      next_due_date: '2027-01-15',
      auto_renew: true,
      original_price_cents: null,
      initial_price_cents: 1250,
      initial_currency: 'USD',
      promo: true,
      flash: true,
      keep: true,
      active: true,
      transferrable: true,
      owned_since: '2025-06-01',
      show_public: true,
      labels: [{ name: `edge-${id}` }],
      ips: ['2001:db8::1', '203.0.113.4'],
      notes: 'line one\nline two',
    })
  })

  test('edit shows the stored values and replaces labels, IPs and disks', async ({ page }) => {
    const id = uid()
    await openList(page)
    const [kept, dropped] = [await seed(page, 'labels', `keep-${id}`), await seed(page, 'labels', `drop-${id}`)]
    const server = await seedServer(page, {
      labels: [kept.id, dropped.id],
      ips: ['203.0.113.10', '2001:db8::10'],
      disks: [
        { size_mb: 50 * 1024, media: 'ssd' },
        { size_mb: 1024 * 1024, media: 'hdd' },
      ],
    })
    await page.goto(`/servers/${server.id}/edit`)
    await expect(main(page).getByRole('heading', { level: 1, name: S.edit })).toBeVisible()
    await expect(field(page, S.hostname)).toHaveValue(String(server.hostname))
    await expect(disk(page, 1).getByLabel(S.diskSize, { exact: true })).toHaveValue('50')
    await expect(disk(page, 2).getByLabel(S.diskSize, { exact: true })).toHaveValue('1')
    await expect(disk(page, 2).getByRole('combobox', { name: S.diskUnit, exact: true })).toContainText('TB')
    await expect(chips(page)).toHaveText(['203.0.113.10', '2001:db8::10'])

    // The initial price is shown on edit, collapsed until asked for.
    await expect(field(page, S.initialAmount)).toHaveCount(0)
    await main(page).getByRole('button', { name: S.changeInitial }).click()
    await expect(field(page, S.initialAmount)).toHaveValue('10.00')

    await picker(page, S.labels).click()
    await page.getByRole('option', { name: dropped.name, exact: true }).click()
    await page.keyboard.press('Escape')
    await pick(page, S.labels, `new-${id}`, true)
    await main(page).getByRole('button', { name: S.removeIp('203.0.113.10') }).click()
    await field(page, S.ipInput).fill('198.51.100.7')
    await field(page, S.ipInput).press('Enter')
    await main(page).getByRole('button', { name: S.removeDisk(1) }).click()
    await expect(disk(page, 2)).toHaveCount(0)
    await main(page).getByRole('button', { name: S.addDisk }).click()
    await disk(page, 2).getByLabel(S.diskSize, { exact: true }).fill('0.5')
    await choose(page, disk(page, 2).getByRole('combobox', { name: S.media, exact: true }), S.medias.ssd)

    await main(page).getByRole('button', { name: S.save }).click()
    await expect(page).toHaveURL(new RegExp(`/servers/${server.id}$`))
    expect(await readServer(page, server.id)).toMatchObject({
      hostname: server.hostname,
      labels: [{ name: kept.name }, { name: `new-${id}` }],
      ips: ['2001:db8::10', '198.51.100.7'],
      disks: [
        { size_mb: 1024 * 1024, media: 'hdd' },
        { size_mb: 512 * 1024, media: 'ssd' },
      ],
      initial_price_cents: 1000,
      initial_currency: 'USD',
    })
  })

  test('an IP typed but not added is checked on Save: invalid blocks it at the IP field, valid is saved', async ({
    page,
  }) => {
    await openList(page)
    const server = await seedServer(page, { ips: ['203.0.113.10'] })
    await page.goto(`/servers/${server.id}/edit`)
    const ip = field(page, S.ipInput)
    await ip.fill('198.51.100.9/24')
    await main(page).getByRole('button', { name: S.save }).click()
    await expect(ip).toBeFocused()
    await expect(ip).toHaveAttribute('aria-invalid', 'true')
    await expect(ip).toHaveAccessibleDescription(S.errors.ip)
    await expect(page).toHaveURL(new RegExp(`/servers/${server.id}/edit$`))

    await ip.fill('198.51.100.9')
    await expect(ip).not.toHaveAttribute('aria-invalid', 'true')
    await main(page).getByRole('button', { name: S.save }).click()
    await expect(page).toHaveURL(new RegExp(`/servers/${server.id}$`))
    expect((await readServer(page, server.id)).ips).toEqual(['203.0.113.10', '198.51.100.9'])
  })

  test('saving a new server raises Total and Active in the stat row without a reload', async ({ page }) => {
    // Stand-in stats that count this test's create, so servers other tests write in parallel can't move them.
    let created = 0
    await page.route('/api/servers/stats', (route) =>
      route.fulfill({
        json: {
          total: 40 + created,
          active: 30 + created,
          keep: 5,
          monthly_cents: 0,
          yearly_cents: 0,
          currency: 'USD',
          not_converted: 0,
        },
      }),
    )
    await page.route('/api/servers', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      const res = await route.fetch()
      if (res.status() === 201) created += 1
      await route.fulfill({ response: res })
    })
    const values = () => main(page).getByRole('region', { name: S.stats.label }).locator('dd')
    await openList(page)
    await expect(values()).toHaveText(['40', '30', '5', '$0.00', '$0.00'])
    await page.evaluate(() => Object.assign(window, { notReloaded: true }))

    const id = uid()
    const entries = [
      [S.provider, await seed(page, 'providers', `Prov-${id}`)],
      [S.location, await seed(page, 'locations', `Loc-${id}`)],
      [S.os, await seed(page, 'os', `OS-${id}`)],
    ] as const
    await main(page).getByRole('link', { name: S.new }).click()
    await field(page, S.hostname).fill(`stat-${id}`)
    for (const [label, entry] of entries) await pick(page, label, entry.name)
    await amount(page).fill('5')
    await main(page).getByRole('button', { name: S.save }).click()
    await expect(page).toHaveURL(/\/servers\/\d+$/)
    await page.getByRole('navigation').getByRole('link', { name: strings.nav.servers }).click()
    await expect(values()).toHaveText(['41', '31', '5', '$0.00', '$0.00'])
    expect(await page.evaluate(() => 'notReloaded' in window)).toBe(true)
  })

  test("a field's error goes when that field changes; the others stay", async ({ page }) => {
    await openNew(page)
    await amount(page).fill('12,50')
    await field(page, S.cpuCores).fill('0')
    await main(page).getByRole('button', { name: S.save }).click()
    await expect(field(page, S.hostname)).toBeFocused()
    await expect(field(page, S.cpuCores)).toHaveAttribute('aria-invalid', 'true')
    await expect(amount(page)).toHaveAttribute('aria-invalid', 'true')
    await amount(page).fill('12.50')
    await expect(amount(page)).not.toHaveAttribute('aria-invalid', 'true')
    await expect(field(page, S.cpuCores)).toHaveAttribute('aria-invalid', 'true')
  })

  test('Flash checks Promo and locks it until Flash is off', async ({ page }) => {
    await openNew(page)
    const [promo, flash] = [flag(page, S.promo), flag(page, S.flash)]
    await expect(promo).not.toBeChecked()
    await flash.click()
    await expect(flash).toBeChecked()
    await expect(promo).toBeChecked()
    await expect(promo).toBeDisabled()
    await flash.click()
    await expect(promo).toBeEnabled()
    await expect(promo).toBeChecked()
    await promo.click()
    await expect(promo).not.toBeChecked()
  })

  test.describe('a refused save', () => {
    test.use({ allowedConsoleErrors: [{ text: failedResource('422'), path: '/api/servers' }] })

    test("puts the core's messages, in words, under their fields and focuses the first", async ({ page }) => {
      await page.route('/api/servers', (route) =>
        route.request().method() === 'POST'
          ? route.fulfill({
              status: 422,
              json: { error: 'validation failed', fields: { hostname: 'required', os_id: 'unknown OS' } },
            })
          : route.continue(),
      )
      await openNew(page)
      await fillRequired(page)
      await main(page).getByRole('button', { name: S.save }).click()
      await expect(field(page, S.hostname)).toBeFocused()
      await expect(field(page, S.hostname)).toHaveAccessibleDescription(E.required.hostname)
      await expect(picker(page, S.os)).toHaveAttribute('aria-invalid', 'true')
      await expect(picker(page, S.os)).toHaveAccessibleDescription(E.core['unknown OS'])
      await expect(page).toHaveURL(/\/servers\/new$/)
      await expect(main(page).getByRole('alert')).toHaveCount(0)
    })

    test('an original price part is invalid only while a message says why', async ({ page }) => {
      const PR = strings.price
      const select = (label: string) => main(page).getByRole('combobox', { name: label, exact: true })
      await openNew(page)
      await fillRequired(page)
      await main(page).getByRole('button', { name: PR.addOriginal }).click()
      await field(page, PR.originalAmount).fill('20')
      // The core refuses the missing currency and term.
      await main(page).getByRole('button', { name: S.save }).click()
      await expect(select(PR.originalCurrency)).toBeFocused()
      const partMissing = E.core['required with the other parts of this price']
      await expect(select(PR.originalTerm)).toHaveAccessibleDescription(partMissing)

      await choose(page, select(PR.originalCurrency), 'GBP')
      await expect(select(PR.originalCurrency)).not.toHaveAttribute('aria-invalid', 'true')
      // The term's own message went with the change; it stays invalid only with the group's message.
      const term = select(PR.originalTerm)
      await expect(term).toHaveAttribute('aria-invalid', 'true')
      await expect(term).toHaveAccessibleDescription(PR.allOrNone)
      await choose(page, term, PR.terms.annual)
      await expect(term).not.toHaveAttribute('aria-invalid', 'true')
      await expect(term).toHaveAccessibleDescription('')
    })
  })

  test.describe('a failed save', () => {
    test.use({ allowedConsoleErrors: [{ text: failedResource('500'), path: '/api/servers' }] })

    test('shows an alert above the buttons and stays on the form', async ({ page }) => {
      await page.route('/api/servers', (route) =>
        route.request().method() === 'POST'
          ? route.fulfill({ status: 500, json: { error: 'internal error' } })
          : route.continue(),
      )
      await openNew(page)
      await fillRequired(page)
      await main(page).getByRole('button', { name: S.save }).click()
      const alert = main(page).getByRole('alert')
      await expect(alert).toHaveText(S.saveFailed('internal error'))
      const save = await main(page).getByRole('button', { name: S.save }).boundingBox()
      expect((await alert.boundingBox())!.y).toBeLessThan(save!.y)
      await expect(page).toHaveURL(/\/servers\/new$/)
    })
  })

  test('at 320 px the form with long values has no overflow and is axe clean', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await openList(page)
    const label = await seed(page, 'labels', `${'l'.repeat(56)}-${uid()}`)
    const server = await seedServer(page, {
      hostname: `${'h'.repeat(60)}.${'o'.repeat(60)}.${'s'.repeat(60)}.${'t'.repeat(60)}.example`,
      plan: 'p'.repeat(128),
      cpu_model: 'c'.repeat(128),
      disks: [
        { size_mb: 1024 * 1024 * 1024, media: 'nvme' },
        { size_mb: 1536, media: 'ssd' },
      ],
      labels: [label.id],
      ips: ['2001:db8:1234:5678:9abc:def0:1234:5678', 'fe80:1:2:3:4:5:6:7', '203.0.113.200'],
      notes: 'n'.repeat(2000),
    })
    await page.goto(`/servers/${server.id}/edit`)
    await expect(main(page).getByRole('heading', { level: 1, name: S.edit })).toBeVisible()
    await main(page).getByRole('button', { name: S.changeInitial }).click()
    await settled(page)
    await expectNoHorizontalOverflow(page)
    await expectNoSeriousAxeViolations(page)

    await openNew(page)
    await main(page).getByRole('button', { name: S.addDisk }).click()
    await main(page).getByRole('button', { name: S.addDisk }).click()
    await expectNoHorizontalOverflow(page)
    await expectNoSeriousAxeViolations(page)
  })
})

for (const width of [320, 390]) {
  test.describe(`phone ${width}px`, () => {
    const height = 700
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height })
    })
    const trigger = (page: Page, label: string) =>
      main(page).getByRole('button', { name: new RegExp(`^${label}\\b`) })

    test('a single picker opens a full-height sheet, selects, creates, and returns focus', async ({ page }) => {
      const id = uid()
      const existing = `Contabo-${id}`
      // 64 characters, unbroken: the button wraps it at 320 px.
      const created = `Netcup${'x'.repeat(51)}-${id}`
      await openNew(page)
      await seed(page, 'providers', existing)
      await page.reload()

      const provider = trigger(page, S.provider)
      await expect(provider).toContainText(P.choose)
      await provider.click()
      const sheet = page.getByRole('dialog', { name: S.provider })
      await expect(sheet).toBeVisible()
      await settled(page)
      const box = (await sheet.boundingBox())!
      expect(Math.round(box.x)).toBe(0)
      expect(Math.round(box.y)).toBe(0)
      expect(Math.round(box.width)).toBe(width)
      expect(Math.round(box.height)).toBe(height)

      const search = sheet.getByRole('combobox')
      await expect(search).toBeFocused()
      await expectNoHorizontalOverflow(page)
      await expectNoSeriousAxeViolations(page)
      await search.fill(`contabo-${id}`)
      await expect(options(page)).toHaveText([existing])
      for (const h of await options(page).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) {
        expect(h).toBeGreaterThanOrEqual(44)
      }
      await options(page).first().click()
      await expect(sheet).toBeHidden()
      await expect(provider).toBeFocused()
      await expect(provider).toContainText(existing)

      // Create in place from the sheet.
      await provider.click()
      await page.getByRole('dialog', { name: S.provider }).getByRole('combobox').fill(created)
      await expect(options(page)).toHaveText([P.create(created)])
      await options(page).first().click()
      await expect(page.getByRole('dialog')).toBeHidden()
      await expect(provider).toContainText(created)
      await expect(provider).toBeFocused()
      await expect.poll(() => catalogNames(page, 'providers')).toContain(created)

      // Escape closes without changing the value and returns focus.
      await provider.press('Enter')
      await expect(page.getByRole('dialog', { name: S.provider })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toBeHidden()
      await expect(provider).toBeFocused()
      await expect(provider).toContainText(created)
      await expectNoHorizontalOverflow(page)
    })

    test('the labels sheet adds and removes several labels and closes with Done', async ({ page }) => {
      const id = uid()
      const [a, b] = [`dev-${id}`, `eu-${id}`]
      await openNew(page)
      await seed(page, 'labels', a)
      await page.reload()

      const labels = trigger(page, S.labels)
      await expect(labels).toContainText(P.none)
      await labels.click()
      const sheet = page.getByRole('dialog', { name: S.labels })
      await expect(sheet).toBeVisible()
      const search = sheet.getByRole('combobox')
      await search.fill(a)
      await options(page).filter({ hasText: a }).click()
      await search.fill(b)
      await options(page).first().click()
      await expect(sheet).toBeVisible()
      await expect.poll(() => catalogNames(page, 'labels')).toContain(b)

      await search.fill(a)
      await expect(options(page).filter({ hasText: a })).toHaveAttribute('aria-selected', 'true')
      await options(page).filter({ hasText: a }).click()
      await expect(options(page).filter({ hasText: a })).toHaveAttribute('aria-selected', 'false')

      await sheet.getByRole('button', { name: P.done }).click()
      await expect(sheet).toBeHidden()
      await expect(labels).toBeFocused()
      await expect(labels).toContainText(b)
      await expect(labels).not.toContainText(a)
      await expectNoHorizontalOverflow(page)
    })
  })
}

test.describe('the detail page and the list', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
  })
  const card = (page: Page, title: string) => main(page).getByRole('region', { name: title, exact: true })
  /** The value next to a term in a card's description list. */
  const value = (scope: Locator, term: string) =>
    scope
      .getByRole('term')
      .filter({ hasText: new RegExp(`^${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
      .locator('xpath=following-sibling::dd[1]')

  test('shows every saved field and the money the core computed, notes as text with line breaks', async ({
    page,
  }) => {
    const id = uid()
    await openList(page)
    const [a, b] = [await seed(page, 'labels', `zeta-${id}`), await seed(page, 'labels', `Alpha-${id}`)]
    const notes = '<b>not bold</b>\nsecond line'
    const server = await seedServer(page, {
      hostname: `fra-${id}.example.net`,
      plan: 'VPS L',
      virt: 'lxc',
      cpu_cores: 4,
      cpu_model: 'AMD EPYC 7543',
      ram_mb: 1536,
      disks: [
        { size_mb: 100 * 1024, media: 'nvme' },
        { size_mb: 2 * 1024 * 1024, media: 'hdd' },
      ],
      port_speed_mbps: 2500,
      network_type: 'dual',
      price_cents: 1250,
      next_due_date: '2027-01-15',
      auto_renew: true,
      original_price_cents: 2500,
      original_currency: 'USD',
      original_term: 'monthly',
      flash: true,
      keep: false,
      transferrable: true,
      owned_since: '2025-06-01',
      labels: [a.id, b.id],
      ips: ['203.0.113.4', '2001:db8::1'],
      notes,
    })
    // POST sets the initial price from the price; a PUT gives it a value to compare against.
    const res = await page.request.put(`/api/servers/${server.id}`, {
      data: {
        ...server,
        provider_id: (server.provider as { id: number }).id,
        location_id: (server.location as { id: number }).id,
        os_id: (server.os as { id: number }).id,
        labels: [a.id, b.id],
        initial_price_cents: 1000,
        initial_currency: 'USD',
      },
      headers: await writeHeaders(page),
    })
    expect(res.status(), await res.text()).toBe(200)

    await page.goto(`/servers/${server.id}`)
    await expect(main(page).getByRole('heading', { level: 1, name: `fra-${id}.example.net` })).toBeVisible()
    await expect(main(page).getByRole('list', { name: S.flags })).toHaveText([S.promo, S.flash].join(''))

    const srv = card(page, S.sections.server)
    const name = (key: string) => (server[key] as { name: string }).name
    await expect(value(srv, S.plan)).toHaveText('VPS L')
    await expect(value(srv, S.provider)).toHaveText(name('provider'))
    await expect(value(srv, S.location)).toHaveText(name('location'))
    await expect(value(srv, S.os)).toHaveText(name('os'))
    await expect(value(srv, S.virt)).toHaveText(S.virts.lxc)
    await expect(value(srv, S.transferrable)).toHaveText(S.yes)
    await expect(value(srv, S.ownedSince)).toHaveText('2025-06-01')
    await expect(value(srv, S.showPublic)).toHaveText(S.no)

    const specs = card(page, S.sections.specs)
    await expect(value(specs, S.cpuCores)).toHaveText('4')
    await expect(value(specs, S.cpuModel)).toHaveText('AMD EPYC 7543')
    await expect(value(specs, S.ram)).toHaveText('1.5 GB')
    await expect(value(specs, S.disks).getByRole('listitem')).toHaveText(['100 GB NVMe', '2 TB HDD'])
    await expect(value(specs, S.bandwidth)).toHaveText(S.unlimited)
    await expect(value(specs, S.port)).toHaveText('2.5 Gbit/s')
    await expect(value(specs, S.networkType)).toHaveText(S.networkTypes.dual)

    const price = card(page, S.sections.price)
    await expect(value(price, strings.price.amount)).toHaveText(S.priceTerm('$12.50', strings.price.terms.monthly))
    await expect(value(price, S.monthly)).toHaveText('$12.50')
    await expect(value(price, S.yearly)).toHaveText('$150.00')
    await expect(value(price, S.nextDue)).toHaveText('2027-01-15')
    await expect(value(price, strings.price.autoRenew)).toHaveText(S.yes)
    await expect(value(price, strings.price.original)).toContainText(S.priceTerm('$25.00', strings.price.terms.monthly))
    await expect(value(price, strings.price.original)).toContainText(strings.price.off(50))
    await expect(value(price, strings.price.original)).toContainText(strings.price.saves('$150.00', true))
    await expect(value(price, S.initial)).toContainText('$10.00')
    await expect(value(price, S.initial)).toContainText(S.sincePurchase('+25'))

    // Labels in name order, case-insensitively.
    await expect(card(page, S.labels).getByRole('listitem')).toHaveText([`Alpha-${id}`, `zeta-${id}`])
    await expect(card(page, S.ips).getByRole('listitem')).toHaveText([/203\.0\.113\.4/, /2001:db8::1/])
    const shown = card(page, S.notes).getByText('not bold', { exact: false })
    expect(await shown.innerText()).toBe(notes)
    await expect(card(page, S.notes).locator('b')).toHaveCount(0)
  })

  test('marks an inactive server and a price without a rate as not converted', async ({ page }) => {
    await openList(page)
    const server = await seedServer(page, { active: false, currency: 'CHF', term: 'annual' })
    await page.goto(`/servers/${server.id}`)
    await expect(main(page).getByRole('list', { name: S.flags })).toHaveText([S.inactive, S.keep].join(''))
    const price = card(page, S.sections.price)
    await expect(value(price, S.monthly)).toHaveText(S.notConverted)
    await expect(value(price, S.yearly)).toHaveText(S.notConverted)
    // Same currency as the price: compared without a rate.
    await expect(value(price, S.initial)).toContainText(S.unchangedSincePurchase)
  })

  test('delete asks first: Cancel keeps the server, Delete removes it and returns to the list', async ({ page }) => {
    await openList(page)
    const server = await seedServer(page)
    const name = String(server.hostname)
    await page.goto('/servers')
    await expect(main(page).getByRole('link', { name })).toBeVisible()
    await main(page).getByRole('link', { name }).click()
    await expect(page).toHaveURL(new RegExp(`/servers/${server.id}$`))

    const del = main(page).getByRole('button', { name: S.delete, exact: true })
    await del.click()
    const dialog = page.getByRole('alertdialog', { name: S.deleteTitle(name) })
    await expect(dialog).toBeVisible()
    await settled(page)
    await expectNoSeriousAxeViolations(page)
    await dialog.getByRole('button', { name: S.cancel }).click()
    await expect(dialog).toBeHidden()
    await expect(del).toBeFocused()
    expect((await page.request.get(`/api/servers/${server.id}`)).status()).toBe(200)

    await del.click()
    await page.getByRole('alertdialog').getByRole('button', { name: S.delete, exact: true }).click()
    await expect(page).toHaveURL(/\/servers$/)
    await expect(main(page).getByRole('heading', { level: 1, name: strings.nav.servers })).toBeVisible()
    await expect(main(page).getByRole('link', { name })).toHaveCount(0)
    expect((await page.request.get(`/api/servers/${server.id}`)).status()).toBe(404)
  })

  test('list → detail → edit → detail shows the edit', async ({ page }) => {
    await openList(page)
    const server = await seedServer(page, { active: false })
    const name = String(server.hostname)
    // Inactive: not on the default Active tab.
    await page.goto('/servers?status=all')
    await page.waitForLoadState('networkidle')
    const row = main(page).getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) })
    await expect(row.getByRole('cell')).toHaveText([
      name,
      String((server.provider as { name: string }).name),
      String((server.location as { name: string }).name),
      S.priceTerm('$10.00', strings.price.terms.monthly),
      S.notSet,
      '',
      [S.inactive, S.keep].join(''),
    ])
    await row.getByRole('link', { name }).click()
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await main(page).getByRole('link', { name: S.editAction }).click()
    await expect(page).toHaveURL(new RegExp(`/servers/${server.id}/edit$`))
    await main(page).getByLabel(S.plan, { exact: true }).fill('Edited plan')
    await main(page).getByRole('button', { name: S.save }).click()
    await expect(page).toHaveURL(new RegExp(`/servers/${server.id}$`))
    await expect(value(card(page, S.sections.server), S.plan)).toHaveText('Edited plan')
  })

  test('a list row lines its cells up: hostname and provider text start at the same height', async ({ page }) => {
    await openList(page)
    const server = await seedServer(page)
    const name = String(server.hostname)
    await page.reload()
    const row = main(page).getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) })
    const textTop = (cell: Locator) =>
      cell.evaluate((td) => {
        const range = document.createRange()
        range.selectNodeContents(document.createTreeWalker(td, NodeFilter.SHOW_TEXT).nextNode()!)
        return range.getBoundingClientRect().top
      })
    const [hostname, provider] = [await textTop(row.getByRole('cell').nth(0)), await textTop(row.getByRole('cell').nth(1))]
    expect(Math.abs(hostname - provider), `hostname ${hostname}, provider ${provider}`).toBeLessThanOrEqual(2)
  })

  test('below md the list shows cards that link to the detail page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await openList(page)
    const server = await seedServer(page, { active: false })
    const name = String(server.hostname)
    // Inactive: not on the default Active tab.
    await page.goto('/servers?status=all')
    await page.waitForLoadState('networkidle')
    await expect(main(page).getByRole('table')).toBeHidden()
    const item = main(page).getByRole('link', { name: new RegExp(`^${name}\\b`) })
    await expect(item).toContainText(S.inactive)
    await expect(item).toContainText(S.priceTerm('$10.00', strings.price.terms.monthly))
    await item.click()
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })

  test.describe('an unknown id', () => {
    test.use({ allowedConsoleErrors: [{ text: failedResource('404'), path: /^\/api\/servers\/\d+$/ }] })

    for (const path of ['/servers/999999999', '/servers/abc', '/servers/999999999/edit']) {
      test(`${path} shows the not-found page`, async ({ page }) => {
        await page.goto(path)
        await expect(main(page).getByRole('heading', { level: 1, name: strings.notFound.title })).toBeVisible()
      })
    }
  })
})
