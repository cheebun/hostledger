import { z } from '@/lib/zod'
import { guardedStorage } from '@/stores/preferences'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { MAX_WIDTH, MIN_WIDTH } from './list'

/** The column choices kept per browser. `widths` holds only the columns resized away from their default. */
export type ColumnPrefs<Id extends string> = {
  visible: Id[]
  widths: Partial<Record<Id, number>>
}

/**
 * Choices a type keeps beside its columns, which Reset leaves alone. Each schema field must `.catch()` its default:
 * the defaults are what the schema makes of `{}`.
 */
export type ExtraPrefs<Extra extends object, Actions extends object> = {
  schema: z.ZodType<Extra>
  actions(set: (patch: Partial<Extra>) => void): Actions
}

/** For a list that keeps only its columns. */
export const NO_EXTRA: ExtraPrefs<Record<never, never>, Record<never, never>> = {
  schema: z.object({}),
  actions() {
    return {}
  },
}

type ListPrefsConfig<Id extends string, Extra extends object, Actions extends object> = {
  /** The localStorage key. */
  key: string
  columnIds: readonly Id[]
  defaultVisible: readonly Id[]
  /** The column that can't be hidden. */
  alwaysOn: Id
  extra: ExtraPrefs<Extra, Actions>
}

const StoredSchema = z.record(z.string(), z.unknown())

function clampWidth(px: number): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(px)))
}

/** A persisted zustand store of one list's column choices plus its extra fields; anything stored that is invalid falls back to defaults. */
export function createListPrefs<Id extends string, Extra extends object, Actions extends object>(
  config: ListPrefsConfig<Id, Extra, Actions>,
) {
  const { key, columnIds, defaultVisible, alwaysOn, extra } = config
  type Prefs = ColumnPrefs<Id> & Extra

  /** The known columns in `ids`, in the fixed order, without duplicates; the always-on column included. */
  function visibleColumns(ids: readonly unknown[]): Id[] {
    return columnIds.filter((id) => id === alwaysOn || ids.includes(id))
  }

  function defaults(): Prefs {
    return { visible: [...defaultVisible], widths: {}, ...extra.schema.parse({}) }
  }

  /** The stored widths of known columns, clamped; a width that is not a number is dropped. */
  function knownWidths(value: unknown): Partial<Record<Id, number>> {
    const widths: Partial<Record<Id, number>> = {}
    const stored = StoredSchema.safeParse(value)
    if (!stored.success) return widths
    for (const id of columnIds) {
      const px = stored.data[id]
      if (typeof px === 'number' && Number.isFinite(px)) widths[id] = clampWidth(px)
    }
    return widths
  }

  // Each field falls back on its own; a stored value that is not an object falls back whole.
  function parseListPrefs(value: unknown): Prefs {
    const stored = StoredSchema.safeParse(value)
    if (!stored.success) return defaults()
    const { visible, widths } = stored.data
    return {
      visible: Array.isArray(visible) ? visibleColumns(visible) : [...defaultVisible],
      widths: knownWidths(widths),
      ...extra.schema.catch(() => extra.schema.parse({})).parse(stored.data),
    }
  }

  type State = Prefs & {
    setVisible(id: Id, on: boolean): void
    setWidth(id: Id, px: number): void
    /** The chooser's Reset: default columns and widths; the extra fields stay. */
    resetColumns(): void
  } & Actions

  const useListPrefs = create<State>()(
    persist<State, [], [], Prefs>(
      (setState, get) => {
        // TS can't see a patch of one part of a generic intersection as a Partial of the whole; each patch here is one.
        const set = setState as (patch: Partial<ColumnPrefs<Id>> | Partial<Extra>) => void
        return {
          ...defaults(),
          setVisible(id, on) {
            const { visible } = get()
            set({ visible: visibleColumns(on ? [...visible, id] : visible.filter((v) => v !== id)) })
          },
          setWidth(id, px) {
            set({ widths: { ...get().widths, [id]: clampWidth(px) } })
          },
          resetColumns() {
            set({ visible: [...defaultVisible], widths: {} })
          },
          ...extra.actions(set),
        }
      },
      {
        name: key,
        storage: guardedStorage<Prefs>(),
        version: 0,
        // Validating strips the actions and keeps exactly the choices.
        partialize: parseListPrefs,
        // Any stored version is accepted; validation does the rest (without this zustand logs a console error).
        migrate: parseListPrefs,
        merge: (persisted, current) => ({ ...current, ...parseListPrefs(persisted) }),
      },
    ),
  )

  return { useListPrefs, parseListPrefs, DEFAULT_LIST_PREFS: defaults() }
}
