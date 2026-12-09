import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACCENTS, MODES, STORAGE_KEY, applyTheme, usePreferences, type Prefs } from './preferences'

const themeInit = readFileSync(new URL('../../public/theme-init.js', import.meta.url), 'utf8')

function memoryStorage(initial: string | null) {
  const data = new Map<string, string>()
  if (initial !== null) data.set(STORAGE_KEY, initial)
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
}

/** Just enough of <html> for applyTheme and theme-init.js. */
function fakeRoot() {
  const classes = new Set<string>()
  const attrs = new Map<string, string>()
  const root = {
    classList: {
      add: (c: string) => void classes.add(c),
      remove: (c: string) => void classes.delete(c),
      toggle: (c: string, force: boolean) => (force ? classes.add(c) : classes.delete(c), force),
    },
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
  }
  return { root: root as unknown as Element, seen: () => ({ dark: classes.has('dark'), accent: attrs.get('data-accent') }) }
}

const media = (dark: boolean) => () => ({ matches: dark })

async function load(raw: string | null): Promise<Prefs> {
  vi.stubGlobal('window', { localStorage: memoryStorage(raw) })
  await usePreferences.persist.rehydrate()
  const { mode, accent } = usePreferences.getState()
  return { mode, accent }
}

function runThemeInit(window: object, systemDark: boolean) {
  const { root, seen } = fakeRoot()
  runInNewContext(themeInit, { window: { matchMedia: media(systemDark), ...window }, document: { documentElement: root } })
  return seen()
}

const stored = (state: unknown, version = 0) => JSON.stringify({ state, version })

const cases: [string, string | null, Prefs][] = [
  ['absent', null, { mode: 'system', accent: 'neutral' }],
  ['not JSON', '{not json', { mode: 'system', accent: 'neutral' }],
  ['a number', '42', { mode: 'system', accent: 'neutral' }],
  ['a string', '"dark"', { mode: 'system', accent: 'neutral' }],
  ['an array', '[]', { mode: 'system', accent: 'neutral' }],
  ['no state wrapper', JSON.stringify({ mode: 'dark', accent: 'rose' }), { mode: 'system', accent: 'neutral' }],
  ['state not an object', stored('dark'), { mode: 'system', accent: 'neutral' }],
  ['valid', stored({ mode: 'dark', accent: 'rose' }), { mode: 'dark', accent: 'rose' }],
  ['unknown mode', stored({ mode: 'purple', accent: 'rose' }), { mode: 'system', accent: 'rose' }],
  ['wrong accent type', stored({ mode: 'light', accent: 42 }), { mode: 'light', accent: 'neutral' }],
  ['other version', stored({ mode: 'dark', accent: 'blue' }, 7), { mode: 'dark', accent: 'blue' }],
  ...MODES.flatMap((mode) =>
    ACCENTS.map((accent): [string, string, Prefs] => [`${mode}/${accent}`, stored({ mode, accent }), { mode, accent }]),
  ),
]

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('preferences store', () => {
  it.each(cases)('loads %s', async (_name, raw, expected) => {
    const error = vi.spyOn(console, 'error')
    expect(await load(raw)).toEqual(expected)
    expect(error).not.toHaveBeenCalled()
  })

  it('falls back to defaults when localStorage throws on access', async () => {
    usePreferences.setState({ mode: 'dark', accent: 'rose' })
    vi.stubGlobal('window', {
      get localStorage() {
        throw new Error('SecurityError')
      },
    })
    await usePreferences.persist.rehydrate()
    expect(usePreferences.getState()).toMatchObject({ mode: 'system', accent: 'neutral' })
    // Writes are swallowed too.
    expect(() => usePreferences.getState().setMode('dark')).not.toThrow()
  })

  it('persists in the {state, version} format theme-init.js reads', async () => {
    await load(null)
    const window = { localStorage: memoryStorage(null) }
    vi.stubGlobal('window', window)
    usePreferences.getState().setMode('light')
    usePreferences.getState().setAccent('violet')
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '')).toEqual({
      state: { mode: 'light', accent: 'violet' },
      version: 0,
    })
  })
})

describe('applyTheme', () => {
  it.each([
    ['light', false, false],
    ['light', true, false],
    ['dark', false, true],
    ['dark', true, true],
    ['system', false, false],
    ['system', true, true],
  ] as const)('mode %s with system dark %s → dark %s', (mode, systemDark, dark) => {
    const { root, seen } = fakeRoot()
    root.classList.add(dark ? 'other' : 'dark') // a stale class must be removed
    applyTheme({ mode, accent: 'green' }, systemDark, root)
    expect(seen()).toEqual({ dark, accent: 'green' })
  })
})

describe('theme-init.js', () => {
  it.each(cases)('matches the store for %s', async (_name, raw) => {
    const prefs = await load(raw)
    for (const systemDark of [false, true]) {
      const { root, seen } = fakeRoot()
      applyTheme(prefs, systemDark, root)
      expect(runThemeInit({ localStorage: memoryStorage(raw) }, systemDark)).toEqual(seen())
    }
  })

  it('applies defaults and does not throw when localStorage throws', () => {
    const window = Object.defineProperty({}, 'localStorage', {
      get() {
        throw new Error('SecurityError')
      },
    })
    expect(runThemeInit(window, true)).toEqual({ dark: true, accent: 'neutral' })
  })

  it('does not throw when matchMedia is missing', () => {
    const { root } = fakeRoot()
    expect(() => runInNewContext(themeInit, { window: {}, document: { documentElement: root } })).not.toThrow()
  })
})
