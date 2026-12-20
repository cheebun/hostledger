import { Columns3Icon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Menu, MenuCheckboxItem, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '@/components/ui/menu'
import type { ListColumn } from './list'
import type { ColumnPrefs } from './listPrefs'

/** The part of a list's prefs store the chooser reads: the zustand hook from `createListPrefs`. */
type UseChooserPrefs<Id extends string> = <T>(
  select: (prefs: ColumnPrefs<Id> & { setVisible(id: Id, on: boolean): void; resetColumns(): void }) => T,
) => T

type ColumnChooserProps<Id extends string> = {
  /** Every column in its fixed order. */
  columns: readonly ListColumn<Id>[]
  /** The column that can't be hidden: its checkbox is disabled. */
  alwaysOn: Id
  useColumnPrefs: UseChooserPrefs<Id>
  /** The menu button's text. */
  label: string
  /** The Reset entry's text. */
  resetLabel: string
}

/** A menu with one checkbox per column in the fixed order, then Reset (default columns and widths). */
export function ColumnChooser<Id extends string>({ columns, alwaysOn, useColumnPrefs, label, resetLabel }: ColumnChooserProps<Id>) {
  const visible = useColumnPrefs((p) => p.visible)
  const setVisible = useColumnPrefs((p) => p.setVisible)
  const resetColumns = useColumnPrefs((p) => p.resetColumns)

  return (
    <Menu>
      <MenuTrigger render={<Button className="h-11 sm:h-11" variant="outline" />}>
        <Columns3Icon aria-hidden="true" />
        {label}
      </MenuTrigger>
      <MenuPopup align="end">
        {columns.map((c) => (
          <MenuCheckboxItem
            key={c.id}
            className="min-h-11"
            checked={visible.includes(c.id)}
            disabled={c.id === alwaysOn}
            onCheckedChange={(on) => setVisible(c.id, on)}
          >
            {c.label}
          </MenuCheckboxItem>
        ))}
        <MenuSeparator />
        <MenuItem className="min-h-11" onClick={resetColumns}>
          {resetLabel}
        </MenuItem>
      </MenuPopup>
    </Menu>
  )
}
