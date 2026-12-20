import { ColumnChooser as ListColumnChooser } from '@/components/list/ColumnChooser'
import { SWITCH_CLASS } from '@/components/price/AutoRenewSwitch'
import { Field, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { strings } from '@/strings'
import { COLUMNS } from './list'
import { useListPrefs } from './listPrefs'

const S = strings.servers

/** "Columns": one checkbox per column in the fixed order (Hostname always on), then Reset (spec decision 16). */
export function ColumnChooser() {
  return (
    <ListColumnChooser
      columns={COLUMNS}
      alwaysOn="hostname"
      useColumnPrefs={useListPrefs}
      label={S.columnsMenu}
      resetLabel={S.resetColumns}
    />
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
