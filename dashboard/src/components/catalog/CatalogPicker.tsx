import { useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronsUpDownIcon, PlusIcon } from 'lucide-react'
import { ApiError } from '@/api/client'
import { CATALOGS_KEY, createEntry, listQuery } from '@/catalogs/api'
import { isCreate, isNone, noneItem, pickerItems, type CatalogRef, type PickerItem } from '@/catalogs/picker'
import { Button } from '@/components/ui/button'
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
} from '@/components/ui/combobox'
import { Sheet, SheetClose, SheetFooter, SheetHeader, SheetPopup, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import type { CatalogKind } from '@/nav'
import { strings } from '@/strings'

const P = strings.picker

/** `error`: a message shown under the picker; the button is marked invalid and described by it. `none` (single mode
 * only, opt-in): the label of a first option that sets the value to `null`, shown as the choice while it is `null`. */
export type CatalogPickerProps = { kind: CatalogKind; label: string; error?: string } & (
  | { multiple?: false; value: CatalogRef | null; onChange: (value: CatalogRef | null) => void; none?: string }
  | { multiple: true; value: CatalogRef[]; onChange: (value: CatalogRef[]) => void; none?: never }
)

// Tailwind's `md`: a popup below the field from here up, a full-height sheet below it.
const DESKTOP = '(min-width: 48rem)'
const subscribe = (onChange: () => void) => {
  const media = window.matchMedia(DESKTOP)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}
const useDesktop = () => useSyncExternalStore(subscribe, () => window.matchMedia(DESKTOP).matches)

// 44 px targets at every width (the coss defaults are 28–36 px).
const INPUT_CLASS = '*:data-[slot=combobox-input]:h-11 *:data-[slot=combobox-input]:leading-11'
const TRIGGER_CLASS =
  'h-auto min-h-11 w-full justify-between whitespace-normal text-start aria-invalid:border-destructive/36 sm:h-auto sm:min-h-11'
const ITEM_CLASS = 'min-h-11 sm:min-h-11'

// The create option's id (-1) never equals an entry's.
const sameEntry = (a: PickerItem, b: PickerItem) => a.id === b.id
const ref = ({ id, name }: CatalogRef): CatalogRef => ({ id, name })

/**
 * Picks catalog entries (single or multiple) and creates a missing one in place: unless an entry has exactly the typed
 * name (any case), the last option is `Create "<typed>"`, which POSTs it and selects the result. A button opens a search field
 * and the list: in a popup from `md` up, in a full-height sheet below. The search field sits inside the popup
 * because Base UI hides the rest of the page from assistive tech while a popup of an outside input is open.
 */
export function CatalogPicker(props: CatalogPickerProps) {
  const { kind, label, error, multiple = false, none } = props
  const desktop = useDesktop()
  const queryClient = useQueryClient()
  const list = useQuery(listQuery(kind))
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const labelId = useId()
  const controlId = useId()
  const valueId = useId()
  const errorId = useId()

  const selected: CatalogRef[] = props.multiple ? props.value : props.value ? [props.value] : []
  // Read when a create finishes, so a choice made while it ran is kept.
  const latest = useRef(selected)
  latest.current = selected
  const commit = (next: CatalogRef[]) => {
    if (props.multiple) props.onChange(next)
    else props.onChange(next[0] ?? null)
  }

  const create = useMutation({
    mutationFn: (name: string) => createEntry(kind, name),
    onSuccess: ({ entry }) => {
      const picked = ref(entry)
      commit(multiple ? [...latest.current.filter((e) => e.id !== picked.id), picked] : [picked])
      setNotice(P.created(picked.name))
      void queryClient.invalidateQueries({ queryKey: CATALOGS_KEY })
    },
    // The server's reason when it gives one (e.g. a name over 64 characters).
    onError: (e, name) =>
      setNotice(e instanceof ApiError && e.fields?.name ? P.createRefused(name, e.fields.name) : P.createFailed(name)),
  })

  function change(value: PickerItem | readonly PickerItem[] | null) {
    const next = Array.isArray(value) ? value : value ? [value as PickerItem] : []
    const toCreate = next.find(isCreate)
    setNotice('')
    if (toCreate) create.mutate(toCreate.name)
    else commit(next.filter((e) => !isNone(e)).map(ref))
    if (!multiple) setOpen(false)
  }

  const items = pickerItems(list.data ?? [], query, none)
  const status = notice || (list.isError ? P.loadFailed : '')

  const options = (
    <>
      <ComboboxEmpty>{list.isPending ? null : P.empty}</ComboboxEmpty>
      <ComboboxList aria-label={P.options(label)}>
        {(item: PickerItem) => (
          <ComboboxItem key={item.create ? 'create' : item.id} value={item} className={ITEM_CLASS}>
            {item.create ? (
              <span className="inline-flex items-center gap-2">
                <PlusIcon aria-hidden className="size-4 shrink-0" />
                {P.create(item.name)}
              </span>
            ) : (
              item.name
            )}
          </ComboboxItem>
        )}
      </ComboboxList>
    </>
  )

  const root = (children: ReactNode, inline: boolean) => (
    <Combobox<PickerItem, boolean>
      items={items}
      filteredItems={items}
      multiple={multiple}
      value={multiple ? selected : (selected[0] ?? (none === undefined ? null : noneItem(none)))}
      onValueChange={change}
      onInputValueChange={setQuery}
      itemToStringLabel={(item) => item.name}
      isItemEqualToValue={sameEntry}
      open={open}
      onOpenChange={setOpen}
      inline={inline}
      // Typing highlights the first option, so Enter picks it (an entry, or Create when it is the only one).
      autoHighlight
    >
      {children}
    </Combobox>
  )

  const summary = (
    <>
      <span id={valueId} className="min-w-0 wrap-anywhere">
        {selected.length > 0 ? selected.map((e) => e.name).join(', ') : multiple ? P.none : (none ?? P.choose)}
      </span>
      <ChevronsUpDownIcon aria-hidden />
    </>
  )
  // The control's name is the label plus the current choice.
  const triggerProps = {
    id: controlId,
    'aria-labelledby': `${labelId} ${valueId}`,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
    render: <Button variant="outline" className={TRIGGER_CLASS} />,
  }
  const search = <ComboboxInput showTrigger={false} aria-label={P.search(label)} className={INPUT_CLASS} />

  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-2">
      <label id={labelId} htmlFor={controlId} className="font-medium text-base/4.5 sm:text-sm/4">
        {label}
      </label>
      {desktop
        ? root(
            <>
              <ComboboxTrigger {...triggerProps}>{summary}</ComboboxTrigger>
              {/* As wide as the button: sized by its options, a long one made WebKit's popup width oscillate
                  (ResizeObserver loop) once the picker sat in a narrower column. Options wrap instead. */}
              <ComboboxPopup aria-label={label} className="w-(--anchor-width)">
                <div className="p-2 pb-1">{search}</div>
                {options}
              </ComboboxPopup>
            </>,
            false,
          )
        : root(
            <Sheet open={open} onOpenChange={setOpen}>
              <SheetTrigger {...triggerProps}>{summary}</SheetTrigger>
              <SheetPopup
                side="right"
                className="w-full max-w-none pt-safe pb-safe px-safe"
                closeProps={{ 'aria-label': P.close, className: 'absolute end-2 top-2 size-11 sm:size-11' }}
              >
                <SheetHeader className="pe-16">
                  <SheetTitle>{label}</SheetTitle>
                </SheetHeader>
                <div className="px-6 pb-3">{search}</div>
                <div className="min-h-0 flex-1 px-5">{options}</div>
                {multiple && (
                  <SheetFooter>
                    <SheetClose render={<Button className="h-11 sm:h-11" />}>{P.done}</SheetClose>
                  </SheetFooter>
                )}
              </SheetPopup>
            </Sheet>,
            true,
          )}
      {error && (
        <p id={errorId} className="text-destructive-foreground text-xs">
          {error}
        </p>
      )}
      <p role="status" className="text-muted-foreground text-sm empty:sr-only">
        {status}
      </p>
    </div>
  )
}
