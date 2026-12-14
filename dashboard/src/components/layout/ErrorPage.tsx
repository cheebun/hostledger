import { Button } from '@/components/ui/button'
import { strings } from '@/strings'

/** Route error boundary; the error itself is logged by the router, never shown. */
export function ErrorPage() {
  return (
    <div className="flex flex-col items-start gap-3" role="alert">
      <h1 className="font-bold text-2xl">{strings.error.title}</h1>
      <p className="text-muted-foreground">{strings.error.body}</p>
      <Button className="h-11 sm:h-11" onClick={() => window.location.reload()}>
        {strings.error.reload}
      </Button>
    </div>
  )
}
