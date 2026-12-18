import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VISIBLE } from './list'
import { DEFAULT_LIST_PREFS, LIST_PREFS_KEY, useListPrefs, type ListPrefs } from './listPrefs'

function memoryStorage(initial: string | null) {
  const data = new Map<string, string>()
  if (initial !== null) data.set(LIST_PREFS_KEY, initial)
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
}

function prefs(): ListPrefs {
  const { visible, widths, shortHostnames } = useListPrefs.getState()
  return { visible, widths, shortHostnames }
}

async function load(raw: string | null): Promise<ListPrefs> {
  vi.stubGlobal('window', { localStorage: memoryStorage(raw) })
  await useListPrefs.persist.rehydrate()
  return prefs()
}

const stored = (state: unknown) => JSON.stringify({ state, version: 0 })
const defaults: ListPrefs = { visible: [...DEFAULT_VISIBLE], widths: {}, shortHostnames: false }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('list preferences load', () => {
  it.each<[string, string | null, ListPrefs]>([
    ['absent', null, defaults],
    ['not JSON', '{not json', defaults],
    ['a number', '42', defaults],
    ['state not an object', stored('wide'), defaults],
    ['state an array', stored([]), defaults],
    [
      'valid',
      stored({ visible: ['hostname', 'plan', 'ram'], widths: { hostname: 300, ram: 64 }, shortHostnames: true }),
      { visible: ['hostname', 'plan', 'ram'], widths: { hostname: 300, ram: 64 }, shortHostnames: true },
    ],
    [
      'columns out of order, duplicated, or without Hostname',
      stored({ visible: ['ram', 'plan', 'ram'], widths: {}, shortHostnames: false }),
      { ...defaults, visible: ['hostname', 'plan', 'ram'] },
    ],
    [
      'unknown columns',
      stored({ visible: ['hostname', 'uptime', 'plan', 7], widths: { uptime: 100, plan: 200 }, shortHostnames: false }),
      { ...defaults, visible: ['hostname', 'plan'], widths: { plan: 200 } },
    ],
    [
      'widths out of range or not numbers',
      stored({ visible: ['hostname'], widths: { hostname: 12, plan: 1e9, ram: '90', os: null, cpu: 100.6 } }),
      { ...defaults, visible: ['hostname'], widths: { hostname: 48, plan: 960, cpu: 101 } },
    ],
    ['missing fields', stored({ shortHostnames: true }), { ...defaults, shortHostnames: true }],
    [
      'wrong field types',
      stored({ visible: 'all', widths: [300], shortHostnames: 'yes' }),
      defaults,
    ],
  ])('%s', async (_name, raw, expected) => {
    const error = vi.spyOn(console, 'error')
    expect(await load(raw)).toEqual(expected)
    expect(error).not.toHaveBeenCalled()
  })

  it('falls back to defaults when localStorage throws on access', async () => {
    useListPrefs.setState({ shortHostnames: true })
    vi.stubGlobal('window', {
      get localStorage() {
        throw new Error('SecurityError')
      },
    })
    await useListPrefs.persist.rehydrate()
    expect(prefs()).toEqual(defaults)
    expect(() => useListPrefs.getState().setShortHostnames(true)).not.toThrow()
  })
})

describe('list preferences actions', () => {
  it('shows and hides columns in the fixed order; Hostname stays on', async () => {
    await load(null)
    const { setVisible } = useListPrefs.getState()
    setVisible('ram', true)
    setVisible('plan', true)
    expect(prefs().visible).toEqual([...DEFAULT_VISIBLE, 'plan', 'ram'])
    setVisible('provider', false)
    setVisible('hostname', false)
    expect(prefs().visible).toEqual(['hostname', 'location', 'price', 'next_due', 'labels', 'flags', 'plan', 'ram'])
  })

  it('clamps a width to 48–960 px', async () => {
    await load(null)
    const { setWidth } = useListPrefs.getState()
    setWidth('hostname', 10)
    setWidth('plan', 5000)
    setWidth('ram', 99.4)
    expect(prefs().widths).toEqual({ hostname: 48, plan: 960, ram: 99 })
  })

  it('Reset restores the default columns and widths and leaves short hostnames', async () => {
    await load(stored({ visible: ['hostname', 'ram'], widths: { hostname: 400 }, shortHostnames: true }))
    useListPrefs.getState().resetColumns()
    expect(prefs()).toEqual({ ...defaults, shortHostnames: true })
  })

  it('persists only the choices, under its own key', async () => {
    await load(null)
    const window = { localStorage: memoryStorage(null) }
    vi.stubGlobal('window', window)
    useListPrefs.getState().setShortHostnames(true)
    expect(JSON.parse(window.localStorage.getItem(LIST_PREFS_KEY) ?? '')).toEqual({
      state: { ...DEFAULT_LIST_PREFS, shortHostnames: true },
      version: 0,
    })
    expect(LIST_PREFS_KEY).toBe('hostledger:servers-list')
  })
})
