import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import * as domainList from '../src/domains/list'
import * as miscList from '../src/misc/list'
import { nav } from '../src/nav'
import { COLUMN_IDS } from '../src/servers/list'
import { LIST_PREFS_KEY } from '../src/servers/listPrefs'
import { strings } from '../src/strings'
import { SEEDED_DOMAIN, SEEDED_MISC, SEEDED_SERVER } from './admin'
import {
  expect,
  expectNoHorizontalOverflow,
  expectNoSeriousAxeViolations,
  failedResource,
  settled,
  test,
} from './fixtures'

// Every test loads its own page and only reads from the core, so they can share it in parallel.
test.describe.configure({ mode: 'parallel' })

/** Stands for the id (in a path) or the hostname (as a heading) of the server auth.setup.ts seeds; titles are
 * fixed before setup runs, so tests look it up when they open the page. */
const SEEDED = '<seeded>'
/** The same for the domain auth.setup.ts seeds: its id in a path, its name as a heading. */
const SEEDED_DOMAIN_MARK = '<seeded domain>'
/** The same for the misc service auth.setup.ts seeds: its id in a path, its name as a heading. */
const SEEDED_MISC_MARK = '<seeded misc>'
/** Each marker, the file its seed is in, and the seed's heading. */
const SEEDS = [
  {
    mark: SEEDED,
    file: SEEDED_SERVER,
    heading(seed: Record<string, string>) {
      return seed.hostname
    },
  },
  {
    mark: SEEDED_DOMAIN_MARK,
    file: SEEDED_DOMAIN,
    heading(seed: Record<string, string>) {
      return seed.name
    },
  },
  {
    mark: SEEDED_MISC_MARK,
    file: SEEDED_MISC,
    heading(seed: Record<string, string>) {
      return seed.name
    },
  },
]

/** Every nav entry, the sub-pages below, and a 300-character unknown path; a new nav entry joins automatically. */
const routes = [
  ...nav.map(({ to, label }) => ({ path: to, heading: label })),
  { path: '/servers/new', heading: strings.servers.new },
  { path: `/servers/${SEEDED}`, heading: SEEDED },
  { path: `/servers/${SEEDED}/edit`, heading: strings.servers.edit },
  { path: '/domains/new', heading: strings.domains.new },
  { path: `/domains/${SEEDED_DOMAIN_MARK}`, heading: SEEDED_DOMAIN_MARK },
  { path: `/domains/${SEEDED_DOMAIN_MARK}/edit`, heading: strings.domains.edit },
  { path: '/services/new', heading: strings.misc.new },
  { path: `/services/${SEEDED_MISC_MARK}`, heading: SEEDED_MISC_MARK },
  { path: `/services/${SEEDED_MISC_MARK}/edit`, heading: strings.misc.edit },
  { path: `/${'a'.repeat(299)}`, heading: strings.notFound.title },
]
const WIDTHS = [320, 360, 390, 768, 1024, 1440]
const AXE_WIDTHS = [360, 1440]
const MODES = ['light', 'dark'] as const
const MIN_TARGET = 44

type Route = { path: string; heading: string }

const routeName = (path: string) => (path.length > 40 ? `${path.slice(0, 12)}… (${path.length} chars)` : path)

async function openRoute(page: Page, route: Route) {
  const seed = SEEDS.find(({ mark }) => route.path.includes(mark))
  const seeded = seed && (JSON.parse(readFileSync(seed.file, 'utf8')) as Record<string, string>)
  await page.goto(seed ? route.path.replace(seed.mark, String(seeded!.id)) : route.path)
  const heading = seed && route.heading === seed.mark ? seed.heading(seeded!) : route.heading
  await expect(page.locator('main#main').getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible()
}

/** Visible, non-inert interactive elements smaller than 44 × 44, described by tag, name and size. */
async function smallTargets(page: Page) {
  return page.evaluate((min) => {
    const selector = [
      'a[href]',
      'button',
      'input:not([type=hidden])',
      'select',
      'textarea',
      'summary',
      '[role=button]',
      '[role=link]',
      '[role^=menuitem]',
      '[role=tab]',
      '[role=option]',
      '[role=checkbox]',
      '[role=radio]',
      '[role=switch]',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',')
    return [...document.querySelectorAll<HTMLElement>(selector)]
      .filter((el) => !el.closest('[inert]'))
      .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      // A clipped element is visually hidden (sr-only); the skip link is measured separately while focused.
      .filter((el) => getComputedStyle(el).clipPath === 'none')
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width < min || rect.height < min)
      .map(({ el, rect }) => {
        const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)
        const role = el.getAttribute('role')
        return `<${el.tagName.toLowerCase()}${role ? ` role=${role}` : ''}> "${name}" ${Math.round(rect.width)}×${Math.round(rect.height)}`
      })
  }, MIN_TARGET)
}

async function expectTouchTargets(page: Page, state: string) {
  await settled(page)
  const small = await smallTargets(page)
  expect(small, `targets under ${MIN_TARGET}×${MIN_TARGET} with ${state}:\n${small.join('\n')}`).toEqual([])
}

async function expectWidthsAndModes(page: Page, route: Route, colorScheme: (typeof MODES)[number]) {
  await page.emulateMedia({ colorScheme })
  await openRoute(page, route)
  // The default theme mode is `system`, so the emulated scheme decides the class.
  if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)

  for (const width of WIDTHS) {
    await test.step(`${width}px`, async () => {
      await page.setViewportSize({ width, height: 800 })
      await expectNoHorizontalOverflow(page)
      if (AXE_WIDTHS.includes(width)) await expectNoSeriousAxeViolations(page)
    })
  }
}

const widthsTitle = (route: Route, colorScheme: string) =>
  `${routeName(route.path)} ${colorScheme}: no overflow at any width, axe clean at ${AXE_WIDTHS.join(' and ')}px`

for (const route of routes) {
  for (const colorScheme of MODES) {
    test(widthsTitle(route, colorScheme), async ({ page }) => {
      await expectWidthsAndModes(page, route, colorScheme)
    })
  }

  test(`${routeName(route.path)}: touch targets ≥ ${MIN_TARGET}px at 360px, drawer and theme menu closed and open`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await openRoute(page, route)
    await expectTouchTargets(page, 'the drawer closed')

    await page.getByRole('link', { name: strings.frame.skipToContent }).focus()
    await expectTouchTargets(page, 'the skip link focused')

    await page.getByRole('button', { name: strings.theme.menu }).click()
    await expect(page.getByRole('menu')).toBeVisible()
    await expectTouchTargets(page, 'the theme menu open')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toBeHidden()

    await page.getByRole('button', { name: strings.frame.openNav }).click()
    await expect(page.getByRole('dialog', { name: strings.app.name })).toBeVisible()
    await expectTouchTargets(page, 'the drawer open')
  })
}

// The servers list once more with every optional column and Short hostnames on, as stored before the app loads.
for (const colorScheme of MODES) {
  const list: Route = { path: '/servers', heading: strings.nav.servers }
  test(`/servers, every column and short hostnames on, ${colorScheme}: no overflow at any width, axe clean at ${AXE_WIDTHS.join(' and ')}px`, async ({
    page,
  }) => {
    const prefs = { visible: COLUMN_IDS, widths: {}, shortHostnames: true }
    await page.addInitScript(
      ([key, value]) => window.localStorage.setItem(key, value),
      [LIST_PREFS_KEY, JSON.stringify({ state: prefs, version: 0 })],
    )
    await expectWidthsAndModes(page, list, colorScheme)
    // The stored choices took effect (the viewport ends at the widest width, where the table shows).
    const main = page.locator('main#main')
    await expect(main.getByRole('columnheader')).toHaveCount(COLUMN_IDS.length)
    await expect(main.getByRole('switch', { name: strings.servers.shortHostnames })).toBeChecked()
  })
}

// The domains and services lists once more with every optional column on, as stored before the app loads.
const SERVICE_LISTS = [
  { route: { path: '/domains', heading: strings.nav.domains }, key: domainList.LIST_PREFS_KEY, ids: domainList.COLUMN_IDS },
  { route: { path: '/services', heading: strings.nav.services }, key: miscList.LIST_PREFS_KEY, ids: miscList.COLUMN_IDS },
]
for (const { route, key, ids } of SERVICE_LISTS) {
  for (const colorScheme of MODES) {
    test(`${route.path}, every column on, ${colorScheme}: no overflow at any width, axe clean at ${AXE_WIDTHS.join(' and ')}px`, async ({
      page,
    }) => {
      const prefs = { visible: ids, widths: {} }
      await page.addInitScript(
        ([k, value]) => window.localStorage.setItem(k, value),
        [key, JSON.stringify({ state: prefs, version: 0 })],
      )
      await expectWidthsAndModes(page, route, colorScheme)
      // The stored choice took effect (the viewport ends at the widest width, where the table shows).
      await expect(page.locator('main#main').getByRole('columnheader')).toHaveCount(ids.length)
    })
  }
}

test(`drawer at 320px: the grouped nav scrolls inside it, Sign out is reachable, targets ≥ ${MIN_TARGET}px`, async ({
  page,
}) => {
  // Short enough that the drawer content is taller than the screen.
  await page.setViewportSize({ width: 320, height: 480 })
  await openRoute(page, { path: '/', heading: strings.nav.dashboard })
  await page.getByRole('button', { name: strings.frame.openNav }).click()
  const drawer = page.getByRole('dialog', { name: strings.app.name })
  await expect(drawer).toBeVisible()

  const scroller = drawer.locator('[data-slot=scroll-area-viewport]')
  const { scrollHeight, clientHeight } = await scroller.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }))
  expect(scrollHeight, 'drawer content scrolls').toBeGreaterThan(clientHeight)
  const signOut = drawer.getByRole('button', { name: strings.signOut })
  await signOut.scrollIntoViewIfNeeded()
  await expect(signOut).toBeInViewport()

  await expectNoHorizontalOverflow(page)
  await expectTouchTargets(page, 'the drawer open at 320px')
})

test.describe('signed out', () => {
  // The session check answers 401, which the browser logs as a failed resource.
  test.use({
    storageState: { cookies: [], origins: [] },
    allowedConsoleErrors: [{ text: failedResource('401'), path: '/api/auth/session' }],
  })
  const login: Route = { path: '/login', heading: strings.login.title }

  for (const colorScheme of MODES) {
    test(widthsTitle(login, colorScheme), async ({ page }) => {
      await expectWidthsAndModes(page, login, colorScheme)
    })
  }

  test(`/login: touch targets ≥ ${MIN_TARGET}px at 360px`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await openRoute(page, login)
    await expectTouchTargets(page, 'the form')
  })
})
