import { z } from '@/lib/zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createListPrefs, NO_EXTRA } from './listPrefs'

const KEY = 'test:list'
const IDS = ['name', 'vendor', 'tags', 'cost'] as const
const DEFAULT_VISIBLE = ['name', 'vendor', 'tags'] as const

const { useListPrefs, parseListPrefs, DEFAULT_LIST_PREFS } = createListPrefs({
  key: KEY,
  columnIds: IDS,
  defaultVisible: DEFAULT_VISIBLE,
  alwaysOn: 'name',
  extra: {
    schema: z.object({ compact: z.boolean().catch(false) }),
    actions(set) {
      return {
        setCompact(on: boolean) {
          set({ compact: on })
        },
      }
    },
  },
})

function memoryStorage(initial: string | null) {
  const data = new Map<string, string>()
  if (initial !== null) data.set(KEY, initial)
  return {
    getItem(k: string) {
      return data.get(k) ?? null
    },
    setItem(k: string, v: string) {
      data.set(k, v)
    },
    removeItem(k: string) {
      data.delete(k)
    },
  }
}

function prefs() {
  const { visible, widths, compact } = useListPrefs.getState()
  return { visible, widths, compact }
}

async function load(raw: string | null) {
  vi.stubGlobal('window', { localStorage: memoryStorage(raw) })
  await useListPrefs.persist.rehydrate()
  return prefs()
}

function stored(state: unknown) {
  return JSON.stringify({ state, version: 0 })
}

const defaults = { visible: ['name', 'vendor', 'tags'], widths: {}, compact: false }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('list preferences factory', () => {
  it('starts from the default columns and extra defaults', () => {
    expect(DEFAULT_LIST_PREFS).toEqual(defaults)
  })

  it.each<[string, string | null, typeof defaults]>([
    ['absent', null, defaults],
    ['not JSON', '{not json', defaults],
    ['a number', '42', defaults],
    ['state an array', stored([]), defaults],
    ['wrong field types', stored({ visible: 'all', widths: [300], compact: 'yes' }), defaults],
    [
      'unknown columns, duplicates, no always-on column',
      stored({ visible: ['cost', 'uptime', 'cost', 7], widths: { uptime: 100, cost: 70 }, compact: true }),
      { visible: ['name', 'cost'], widths: { cost: 70 }, compact: true },
    ],
    [
      'widths out of range or not numbers',
      stored({ visible: ['name'], widths: { name: 12, vendor: 1e9, tags: '90', cost: 100.6 } }),
      { ...defaults, visible: ['name'], widths: { name: 48, vendor: 960, cost: 101 } },
    ],
  ])('loads %s', async (_name, raw, expected) => {
    const error = vi.spyOn(console, 'error')
    expect(await load(raw)).toEqual(expected)
    expect(error).not.toHaveBeenCalled()
  })

  it('parses outside the store the same way', () => {
    expect(parseListPrefs(null)).toEqual(defaults)
    expect(parseListPrefs({ visible: ['tags'], compact: true })).toEqual({ visible: ['name', 'tags'], widths: {}, compact: true })
  })

  it('keeps the always-on column, the fixed order and clamped widths', async () => {
    await load(null)
    const { setVisible, setWidth } = useListPrefs.getState()
    setVisible('cost', true)
    setVisible('name', false)
    setVisible('vendor', false)
    setWidth('tags', 10)
    expect(prefs()).toEqual({ ...defaults, visible: ['name', 'tags', 'cost'], widths: { tags: 48 } })
  })

  it('Reset restores columns and widths, and the extra field survives', async () => {
    await load(stored({ visible: ['name'], widths: { name: 400 }, compact: false }))
    useListPrefs.getState().setCompact(true)
    useListPrefs.getState().resetColumns()
    expect(prefs()).toEqual({ ...defaults, compact: true })
  })

  it('persists only the choices, under its key', async () => {
    await load(null)
    const window = { localStorage: memoryStorage(null) }
    vi.stubGlobal('window', window)
    useListPrefs.getState().setCompact(true)
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? '')).toEqual({ state: { ...defaults, compact: true }, version: 0 })
  })

  it('works without extra fields', () => {
    const plain = createListPrefs({ key: 'test:plain', columnIds: IDS, defaultVisible: ['name'], alwaysOn: 'name', extra: NO_EXTRA })
    expect(plain.DEFAULT_LIST_PREFS).toEqual({ visible: ['name'], widths: {} })
    expect(plain.parseListPrefs({ visible: ['cost'], compact: true })).toEqual({ visible: ['name', 'cost'], widths: {} })
  })
})
