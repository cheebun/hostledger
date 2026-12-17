/** A catalog entry as a picker holds it, and as server responses reference it. */
export type CatalogRef = { id: number; name: string }

/** A picker option: an entry, or `Create "<name>"` (`create: true`, id unused). */
export type PickerItem = CatalogRef & { create?: true }

export const isCreate = (item: PickerItem): boolean => item.create === true

/**
 * The entries whose name contains the trimmed query (any case), then the create option unless the query is blank or
 * an entry already has exactly that name in some case (owner decision 2026-12-18).
 */
export function pickerItems(entries: readonly CatalogRef[], query: string): PickerItem[] {
  const name = query.trim()
  const key = name.toLowerCase()
  const matches: PickerItem[] = entries.filter((e) => e.name.toLowerCase().includes(key))
  const exists = matches.some((e) => e.name.toLowerCase() === key)
  return !name || exists ? matches : [...matches, { id: -1, name, create: true }]
}
