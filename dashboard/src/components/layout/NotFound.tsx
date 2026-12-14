import { useRouterState } from '@tanstack/react-router'
import { strings } from '@/strings'

export function NotFound() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  return (
    <div className="flex flex-col gap-2">
      <h1 className="font-bold text-2xl">{strings.notFound.title}</h1>
      <p className="text-muted-foreground">{strings.notFound.body}</p>
      <code className="break-all rounded-md bg-muted px-2 py-1 text-sm">{pathname}</code>
    </div>
  )
}
