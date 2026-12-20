import { createListPrefs, type ColumnPrefs } from '@/components/list/listPrefs'
import { z } from '@/lib/zod'
import { COLUMN_IDS, DEFAULT_VISIBLE, type ColumnId } from './list'

export const LIST_PREFS_KEY = 'hostledger:servers-list'

/** The list choices kept per browser; short hostnames outlive the chooser's Reset (spec decision 16). */
export type ListPrefs = ColumnPrefs<ColumnId> & { shortHostnames: boolean }

export const { useListPrefs, parseListPrefs, DEFAULT_LIST_PREFS } = createListPrefs({
  key: LIST_PREFS_KEY,
  columnIds: COLUMN_IDS,
  defaultVisible: DEFAULT_VISIBLE,
  alwaysOn: 'hostname',
  extra: {
    schema: z.object({ shortHostnames: z.boolean().catch(false) }),
    actions(set) {
      return {
        setShortHostnames(on: boolean) {
          set({ shortHostnames: on })
        },
      }
    },
  },
})
