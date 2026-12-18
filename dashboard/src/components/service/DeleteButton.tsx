import { useMutation } from '@tanstack/react-query'
import { Trash2Icon } from 'lucide-react'
import { ApiError } from '@/api/client'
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
import { Button } from '@/components/ui/button'
import { strings } from '@/strings'
import { BUTTON_CLASS } from './fields'

const S = strings.servers

/** Delete behind an Alert Dialog: `remove` calls the API, `onDeleted` updates the cache and leaves the page. */
export function DeleteButton({
  title,
  body,
  failed,
  remove,
  onDeleted,
}: {
  title: string
  body: string
  failed: (reason: string) => string
  remove: () => Promise<unknown>
  onDeleted: () => Promise<unknown>
}) {
  const mutation = useMutation({ mutationFn: remove, onSuccess: onDeleted })
  const error = mutation.error && failed(mutation.error instanceof ApiError ? mutation.error.message : strings.api.unexpected)

  return (
    <AlertDialog onOpenChange={(open) => open && mutation.reset()}>
      <AlertDialogTrigger render={<Button variant="destructive-outline" className={BUTTON_CLASS} />}>
        <Trash2Icon aria-hidden />
        {S.delete}
      </AlertDialogTrigger>
      {/* On success the page is gone; the next page takes focus as any navigation does. */}
      <AlertDialogPopup finalFocus={!mutation.isSuccess}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere leading-tight">{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
          {error && (
            <p role="alert" className="text-destructive-foreground text-sm">
              {error}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" className={BUTTON_CLASS} />}>{S.cancel}</AlertDialogClose>
          <Button
            variant="destructive"
            className={BUTTON_CLASS}
            loading={mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {S.delete}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  )
}
