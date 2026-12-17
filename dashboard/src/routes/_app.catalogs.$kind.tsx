import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { CircleAlertIcon } from 'lucide-react'
import { ApiError } from '@/api/client'
import { CATALOGS_KEY, createEntry, deleteEntry, listQuery, renameEntry } from '@/catalogs/api'
import { takenName } from '@/catalogs/names'
import { InUse, type CatalogEntry } from '@/catalogs/schemas'
import { NotFound } from '@/components/layout/NotFound'
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { catalogEntry, type CatalogKind } from '@/nav'
import { strings } from '@/strings'

export const Route = createFileRoute('/_app/catalogs/$kind')({
  head: ({ params }) => ({
    meta: [{ title: strings.pageTitle(catalogEntry(params.kind)?.label ?? strings.notFound.title) }],
  }),
  component: CatalogRoute,
})

// 44 px touch targets at every width; the coss Input sizes its inner <input>.
const INPUT_CLASS = '*:data-[slot=input]:h-11 *:data-[slot=input]:leading-11'
const BUTTON_CLASS = 'h-11 sm:h-11'

/** `fields.name` of a rename onto another entry's name. */
const TAKEN = 'already exists'

/** The field error of a failed name mutation: the server's `fields.name`, else its message. */
const nameError = (e: unknown) =>
  e instanceof ApiError ? (e.fields?.name ?? e.message) : strings.api.unexpected

function CatalogRoute() {
  const { kind } = Route.useParams()
  const entry = catalogEntry(kind)
  if (!entry) return <NotFound />
  // Keyed: switching kinds starts with a fresh form and no leftover highlight.
  return <CatalogPage key={entry.kind} kind={entry.kind} title={entry.label} />
}

function CatalogPage({ kind, title }: { kind: CatalogKind; title: string }) {
  const queryClient = useQueryClient()
  const list = useQuery(listQuery(kind))
  const [status, setStatus] = useState('')
  const [highlight, setHighlight] = useState<number>()
  const addRef = useRef<HTMLInputElement>(null)
  const invalidate = () => queryClient.invalidateQueries({ queryKey: CATALOGS_KEY })
  // A stale "already exists" and its highlight would read as being about the new edit.
  const clearNotice = () => {
    setStatus('')
    setHighlight(undefined)
  }

  useEffect(() => {
    if (highlight !== undefined) document.getElementById(rowId(highlight))?.scrollIntoView({ block: 'nearest' })
  }, [highlight])

  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-bold text-2xl">{title}</h1>
      <AddForm
        kind={kind}
        inputRef={addRef}
        onEdit={clearNotice}
        onAdded={(entry, created) => {
          setHighlight(entry.id)
          setStatus(created ? strings.catalogs.added(entry.name) : strings.catalogs.exists(entry.name))
          void invalidate()
        }}
      />
      <p role="status" className="text-muted-foreground text-sm empty:sr-only">
        {status}
      </p>
      {list.isPending ? (
        <Spinner className="size-6" />
      ) : list.isError ? (
        <Alert variant="error">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{strings.catalogs.loadFailed}</AlertTitle>
          <AlertAction>
            <Button variant="outline" className={BUTTON_CLASS} loading={list.isFetching} onClick={() => void list.refetch()}>
              {strings.catalogs.retry}
            </Button>
          </AlertAction>
        </Alert>
      ) : list.data.length === 0 ? (
        <p className="text-muted-foreground">{strings.empty.body}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.data.map((entry) => (
            <Row
              key={entry.id}
              kind={kind}
              entry={entry}
              highlighted={entry.id === highlight}
              onRenameStart={clearNotice}
              onRenamed={(renamed) => {
                setStatus(strings.catalogs.renamed(renamed.name))
                void invalidate()
              }}
              onDeleted={() => {
                // Gone at once; the refetch confirms it.
                queryClient.setQueryData(listQuery(kind).queryKey, (old) => old?.filter((e) => e.id !== entry.id))
                setStatus(strings.catalogs.deleted(entry.name))
                addRef.current?.focus()
                void invalidate()
              }}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

const rowId = (id: number) => `catalog-entry-${id}`

function AddForm({
  kind,
  inputRef,
  onEdit,
  onAdded,
}: {
  kind: CatalogKind
  inputRef: RefObject<HTMLInputElement | null>
  onEdit: () => void
  onAdded: (entry: CatalogEntry, created: boolean) => void
}) {
  const [name, setName] = useState('')
  const add = useMutation({
    mutationFn: (value: string) => createEntry(kind, value),
    onSuccess: ({ entry, created }) => {
      setName('')
      onAdded(entry, created)
    },
  })

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    add.mutate(name)
  }

  return (
    <form onSubmit={submit}>
      <Field invalid={add.isError}>
        <FieldLabel>{strings.catalogs.name}</FieldLabel>
        <div className="flex w-full gap-2">
          <Input
            ref={inputRef}
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              if (add.isError) add.reset()
              onEdit()
            }}
            autoComplete="off"
            className={INPUT_CLASS}
          />
          <Button type="submit" className={BUTTON_CLASS} loading={add.isPending}>
            {strings.catalogs.add}
          </Button>
        </div>
        {add.isError && <FieldError match>{nameError(add.error)}</FieldError>}
      </Field>
    </form>
  )
}

function Row({
  kind,
  entry,
  highlighted,
  onRenameStart,
  onRenamed,
  onDeleted,
}: {
  kind: CatalogKind
  entry: CatalogEntry
  highlighted: boolean
  onRenameStart: () => void
  onRenamed: (entry: CatalogEntry) => void
  onDeleted: () => void
}) {
  const [editing, setEditing] = useState(false)
  const renameButton = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef(false)
  const reasonId = `${rowId(entry.id)}-reason`

  // Back from the rename input: focus the Rename button again, once it is rendered.
  useEffect(() => {
    if (!editing && returnFocus.current) {
      returnFocus.current = false
      renameButton.current?.focus()
    }
  }, [editing])
  const stopEditing = () => {
    returnFocus.current = true
    setEditing(false)
  }

  return (
    <li
      id={rowId(entry.id)}
      data-highlighted={highlighted || undefined}
      className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 data-highlighted:border-ring data-highlighted:bg-accent"
    >
      {editing ? (
        <RenameForm
          kind={kind}
          entry={entry}
          onDone={(renamed) => {
            if (renamed) onRenamed(renamed)
            stopEditing()
          }}
        />
      ) : (
        <>
          <span className="min-w-0 flex-1 basis-40 wrap-anywhere font-medium">{entry.name}</span>
          {entry.used > 0 && (
            <span className="text-muted-foreground text-sm">{strings.catalogs.usedBy(entry.used)}</span>
          )}
          <div className="flex gap-2">
            <Button
              ref={renameButton}
              variant="outline"
              className={BUTTON_CLASS}
              aria-label={strings.catalogs.renameLabel(entry.name)}
              onClick={() => {
                onRenameStart()
                setEditing(true)
              }}
            >
              {strings.catalogs.rename}
            </Button>
            <DeleteButton
              kind={kind}
              entry={entry}
              onDeleted={onDeleted}
              describedBy={entry.used > 0 ? reasonId : undefined}
            />
          </div>
          {entry.used > 0 && (
            <p id={reasonId} className="basis-full text-muted-foreground text-xs">
              {strings.catalogs.inUse}
            </p>
          )}
        </>
      )}
    </li>
  )
}

function RenameForm({
  kind,
  entry,
  onDone,
}: {
  kind: CatalogKind
  entry: CatalogEntry
  /** Called with the renamed entry after a save, or nothing when cancelled. */
  onDone: (renamed?: CatalogEntry) => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(entry.name)
  const rename = useMutation({
    mutationFn: (value: string) => renameEntry(kind, entry.id, value),
    onSuccess: (renamed) => onDone(renamed),
  })

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (name === entry.name) onDone()
    else rename.mutate(name)
  }

  // The server says only "already exists"; name the entry like the add form does.
  const renameError = (e: unknown) =>
    e instanceof ApiError && e.fields?.name === TAKEN
      ? strings.catalogs.exists(takenName(queryClient.getQueryData(listQuery(kind).queryKey), name, entry.id))
      : nameError(e)

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      onDone()
    }
  }

  return (
    <form className="flex min-w-0 flex-1 flex-wrap items-start gap-2" onSubmit={submit}>
      <Field className="min-w-0 flex-1 basis-48" invalid={rename.isError}>
        <FieldLabel className="sr-only">{strings.catalogs.newName(entry.name)}</FieldLabel>
        <Input
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            if (rename.isError) rename.reset()
          }}
          onKeyDown={onKeyDown}
          autoFocus
          autoComplete="off"
          className={INPUT_CLASS}
        />
        {rename.isError && <FieldError match>{renameError(rename.error)}</FieldError>}
      </Field>
      <div className="flex gap-2">
        <Button type="submit" className={BUTTON_CLASS} loading={rename.isPending}>
          {strings.catalogs.save}
        </Button>
        <Button type="button" variant="outline" className={BUTTON_CLASS} onClick={() => onDone()}>
          {strings.catalogs.cancel}
        </Button>
      </div>
    </form>
  )
}

function DeleteButton({
  kind,
  entry,
  onDeleted,
  describedBy,
}: {
  kind: CatalogKind
  entry: CatalogEntry
  onDeleted: () => void
  describedBy?: string
}) {
  const [open, setOpen] = useState(false)
  const remove = useMutation({
    mutationFn: () => deleteEntry(kind, entry.id),
    onSuccess: () => {
      setOpen(false)
      onDeleted()
    },
  })
  const error = remove.error
  const used = error instanceof ApiError && error.status === 409 ? InUse.safeParse(error.body).data?.used : undefined
  const message = used !== undefined ? strings.catalogs.inUseBy(used) : error && nameError(error)

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) remove.reset()
      }}
    >
      <AlertDialogTrigger
        disabled={entry.used > 0}
        aria-label={strings.catalogs.deleteLabel(entry.name)}
        aria-describedby={describedBy}
        render={<Button variant="destructive-outline" className={BUTTON_CLASS} />}
      >
        {strings.catalogs.delete}
      </AlertDialogTrigger>
      {/* On success the trigger's row is gone; the page moves focus to the add field instead. */}
      <AlertDialogPopup finalFocus={!remove.isSuccess}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere leading-tight">
            {strings.catalogs.deleteTitle(entry.name)}
          </AlertDialogTitle>
          <AlertDialogDescription>{strings.catalogs.deleteBody}</AlertDialogDescription>
          {message && (
            <p role="alert" className="text-destructive-foreground text-sm">
              {message}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" className={BUTTON_CLASS} />}>
            {strings.catalogs.cancel}
          </AlertDialogClose>
          <Button
            variant="destructive"
            className={BUTTON_CLASS}
            loading={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {strings.catalogs.delete}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  )
}
