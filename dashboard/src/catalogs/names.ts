import type { CatalogEntry } from './schemas'

/** The stored name of the other entry a rename collided with (names match case-insensitively), else the typed name. */
export function takenName(entries: CatalogEntry[] | undefined, typed: string, selfId: number): string {
  const name = typed.trim()
  const key = name.toLowerCase()
  return entries?.find((e) => e.id !== selfId && e.name.toLowerCase() === key)?.name ?? name
}
