import type { UseQueryResult } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CircleAlertIcon } from 'lucide-react'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { Term } from '@/lib/money'
import { strings } from '@/strings'
import { BUTTON_CLASS } from './fields'
import { priceText } from './price'

const S = strings.service

/** The fields of an item response the list shows. */
type ListItem = {
  id: number
  name: string
  active: boolean
  price_cents: number
  currency: string
  term: Term
  next_due_date: string | null
}

/** The "Inactive" badge of the detail heading and the list. */
export function InactiveBadge() {
  return <span className="w-fit rounded-sm border px-1.5 py-0.5 font-medium text-foreground text-xs">{S.inactive}</span>
}

// The table's column widths: name, provider, price, due date, flags.
const COLUMNS = ['max-w-0', 'w-1/5 max-w-0', 'w-px', 'w-px', 'w-px']

type Props<T extends ListItem> = {
  list: UseQueryResult<{ items: T[] }>
  /** The detail route every row links to. */
  to: '/domains/$id' | '/services/$id'
  /** The column of the registrar or provider: its header and the name it shows for an item. */
  provider: { label: string; of(item: T): string | undefined }
  /** The column of the due date: its header, and its words on a card. */
  due: { label: string; on(date: string): string }
  loadFailed: string
}

/**
 * The Part 1 list of a service type, in the order the core returns: a table from `md` (name, registrar / provider,
 * price, due date, flags) and cards below; inactive items are muted and flagged; every row links to its detail page.
 * While loading a spinner, on failure an alert with Retry, with no items the empty-state text.
 */
export function SimpleList<T extends ListItem>({ list, to, provider, due, loadFailed }: Props<T>) {
  if (list.isPending) return <Spinner className="size-6" />
  if (list.isError) {
    return (
      <Alert variant="error">
        <CircleAlertIcon aria-hidden />
        <AlertTitle>{loadFailed}</AlertTitle>
        <AlertAction>
          <Button variant="outline" className={BUTTON_CLASS} loading={list.isFetching} onClick={() => void list.refetch()}>
            {S.retry}
          </Button>
        </AlertAction>
      </Alert>
    )
  }
  const items = list.data.items
  if (items.length === 0) return <p className="text-muted-foreground">{strings.empty.body}</p>

  function detail(item: T) {
    return { to, params: { id: String(item.id) } } as const
  }

  return (
    <>
      {/* Auto layout: price, due date and flags take their text's width (`w-px` + no wrap), the provider a fifth,
          and the name the rest; `max-w-0` lets those two cut their text instead of widening the table. */}
      <table className="hidden w-full text-sm md:table">
        <thead>
          <tr className="border-b text-muted-foreground">
            {[S.name, provider.label, strings.price.amount, due.label, S.flags].map((label, i) => (
              <th key={label} scope="col" className={`h-11 truncate px-2 text-start align-middle font-medium ${COLUMNS[i]}`}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} className={item.active ? 'border-b' : 'border-b text-muted-foreground'}>
              <td className="max-w-0 truncate p-2 align-middle">
                <Link
                  {...detail(item)}
                  title={item.name}
                  className="block truncate font-medium leading-11 underline-offset-4 hover:underline"
                >
                  {item.name}
                </Link>
              </td>
              <td className="max-w-0 truncate p-2 align-middle">{provider.of(item)}</td>
              <td className="truncate p-2 align-middle">{priceText(item.price_cents, item.currency, item.term)}</td>
              <td className="truncate p-2 align-middle">{item.next_due_date ?? S.notSet}</td>
              <td className="truncate p-2 align-middle">{!item.active && <InactiveBadge />}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col gap-3 md:hidden">
        {items.map((item) => (
          <li key={item.id}>
            <Link
              {...detail(item)}
              className={`flex flex-col gap-1 rounded-lg border p-3 wrap-anywhere hover:bg-accent ${item.active ? '' : 'text-muted-foreground'}`}
            >
              <span className="font-medium">{item.name}</span>
              <span className="text-sm">{provider.of(item)}</span>
              <span className="text-sm">
                {priceText(item.price_cents, item.currency, item.term)}
                {item.next_due_date && ` · ${due.on(item.next_due_date)}`}
              </span>
              {!item.active && <InactiveBadge />}
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
