/** A catalog entry as a picker holds it, and as server responses reference it. */
export type CatalogRef = { id: number; name: string }

/** A picker option: an entry, `Create "<name>"` (`create: true`, id -1), or the opt-in "none" option (`none: true`,
 * id 0) that clears the choice. */
export type PickerItem = CatalogRef & { create?: true; none?: true }

export const isCreate = (item: PickerItem): boolean => item.create === true
export const isNone = (item: PickerItem): boolean => item.none === true

/** The "none" option labelled `name`; ids start at 1, so 0 is never an entry's. */
export function noneItem(name: string): PickerItem {
  return { id: 0, name, none: true }
}

/**
 * The entries whose name contains the trimmed query (any case), then the create option unless the query is blank or
 * an entry already has exactly that name in some case (owner decision 2026-12-18). With `none` (a label), the "none"
 * option comes first and is filtered like an entry.
 */
export function pickerItems(entries: readonly CatalogRef[], query: string, none?: string): PickerItem[] {
  const name = query.trim()
  const key = name.toLowerCase()
  const all: readonly PickerItem[] = none === undefined ? entries : [noneItem(none), ...entries]
  const matches = all.filter((e) => e.name.toLowerCase().includes(key))
  const exists = matches.some((e) => e.name.toLowerCase() === key)
  return !name || exists ? matches : [...matches, { id: -1, name, create: true }]
}
