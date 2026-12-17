/** A catalog entry as a picker holds it, and as server responses reference it. */
export type CatalogRef = { id: number; name: string }

/** A picker option: an entry, or `Create "<name>"` (`create: true`, id unused). */
export type PickerItem = CatalogRef & { create?: true }

export const isCreate = (item: PickerItem): boolean => item.create === true

/** The entries whose name contains the trimmed query (any case); when none does, only the create option. */
export function pickerItems(entries: readonly CatalogRef[], query: string): PickerItem[] {
  const name = query.trim()
  const key = name.toLowerCase()
  const matches = entries.filter((e) => e.name.toLowerCase().includes(key))
  return matches.length > 0 || !name ? matches : [{ id: -1, name, create: true }]
}
