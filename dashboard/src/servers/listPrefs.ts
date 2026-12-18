import { z } from '@/lib/zod'
import { guardedStorage } from '@/stores/preferences'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { COLUMN_IDS, DEFAULT_VISIBLE, MAX_WIDTH, MIN_WIDTH, type ColumnId } from './list'

export const LIST_PREFS_KEY = 'hostledger:servers-list'

/** The list choices kept per browser. `widths` holds only the columns resized away from their default. */
export type ListPrefs = {
  visible: ColumnId[]
  widths: Partial<Record<ColumnId, number>>
  shortHostnames: boolean
}

export const DEFAULT_LIST_PREFS: ListPrefs = { visible: [...DEFAULT_VISIBLE], widths: {}, shortHostnames: false }

/** The known columns in `ids`, in the fixed order, without duplicates; Hostname is always on. */
function visibleColumns(ids: readonly unknown[]): ColumnId[] {
  return COLUMN_IDS.filter((id) => id === 'hostname' || ids.includes(id))
}

function clampWidth(px: number): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(px)))
}

// Each field falls back on its own; an unknown column or a width that is not a number is dropped.
const ListPrefsSchema = z
  .object({
    visible: z.array(z.unknown()).transform(visibleColumns).catch(() => [...DEFAULT_VISIBLE]),
    widths: z
      .record(z.string(), z.unknown())
      .transform((stored) => {
        const widths: ListPrefs['widths'] = {}
        for (const id of COLUMN_IDS) {
          const px = stored[id]
          if (typeof px === 'number' && Number.isFinite(px)) widths[id] = clampWidth(px)
        }
        return widths
      })
      .catch(() => ({})),
    shortHostnames: z.boolean().catch(false),
  })
  .catch(() => ({ ...DEFAULT_LIST_PREFS, visible: [...DEFAULT_VISIBLE] }))

export function parseListPrefs(value: unknown): ListPrefs {
  return ListPrefsSchema.parse(value)
}

type ListPrefsState = ListPrefs & {
  setVisible(id: ColumnId, on: boolean): void
  setWidth(id: ColumnId, px: number): void
  /** The chooser's Reset: default columns and widths; short hostnames stay (spec decision 16). */
  resetColumns(): void
  setShortHostnames(on: boolean): void
}

export const useListPrefs = create<ListPrefsState>()(
  persist(
    (set) => ({
      ...DEFAULT_LIST_PREFS,
      setVisible(id, on) {
        set(({ visible }) => ({ visible: visibleColumns(on ? [...visible, id] : visible.filter((v) => v !== id)) }))
      },
      setWidth(id, px) {
        set(({ widths }) => ({ widths: { ...widths, [id]: clampWidth(px) } }))
      },
      resetColumns() {
        set({ visible: [...DEFAULT_VISIBLE], widths: {} })
      },
      setShortHostnames(on) {
        set({ shortHostnames: on })
      },
    }),
    {
      name: LIST_PREFS_KEY,
      storage: guardedStorage<ListPrefs>(),
      version: 0,
      partialize: ({ visible, widths, shortHostnames }) => ({ visible, widths, shortHostnames }),
      // Any stored version is accepted as-is; merge validates it (without this zustand logs a console error).
      migrate: (state) => state as ListPrefs,
      merge: (persisted, current) => ({ ...current, ...parseListPrefs(persisted) }),
    },
  ),
)
