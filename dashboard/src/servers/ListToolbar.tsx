import { Columns3Icon } from 'lucide-react'
import { SWITCH_CLASS } from '@/components/price/AutoRenewSwitch'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Menu, MenuCheckboxItem, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '@/components/ui/menu'
import { Switch } from '@/components/ui/switch'
import { strings } from '@/strings'
import { COLUMNS } from './list'
import { useListPrefs } from './listPrefs'

const S = strings.servers

/** "Columns": one checkbox per column in the fixed order (Hostname always on), then Reset (spec decision 16). */
export function ColumnChooser() {
  const visible = useListPrefs((p) => p.visible)
  const setVisible = useListPrefs((p) => p.setVisible)
  const resetColumns = useListPrefs((p) => p.resetColumns)

  return (
    <Menu>
      <MenuTrigger render={<Button className="h-11 sm:h-11" variant="outline" />}>
        <Columns3Icon aria-hidden="true" />
        {S.columnsMenu}
      </MenuTrigger>
      <MenuPopup align="end">
        {COLUMNS.map((c) => (
          <MenuCheckboxItem
            key={c.id}
            className="min-h-11"
            checked={visible.includes(c.id)}
            disabled={c.id === 'hostname'}
            onCheckedChange={(on) => setVisible(c.id, on)}
          >
            {c.label}
          </MenuCheckboxItem>
        ))}
        <MenuSeparator />
        <MenuItem className="min-h-11" onClick={resetColumns}>
          {S.resetColumns}
        </MenuItem>
      </MenuPopup>
    </Menu>
  )
}

/** Hostnames up to their first dot in the table and the cards; starts off (spec decision 8). */
export function ShortHostnamesSwitch() {
  const on = useListPrefs((p) => p.shortHostnames)
  const setShortHostnames = useListPrefs((p) => p.setShortHostnames)

  return (
    <Field>
      <FieldLabel className="cursor-pointer">
        <Switch checked={on} onCheckedChange={(checked) => setShortHostnames(checked)} className={SWITCH_CLASS} />
        {S.shortHostnames}
      </FieldLabel>
    </Field>
  )
}
