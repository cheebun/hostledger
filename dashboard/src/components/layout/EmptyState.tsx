import { strings } from '@/strings'

/** Placeholder page body until a module replaces the page. */
export function EmptyState({ title }: { title: string }) {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="font-bold text-2xl">{title}</h1>
      <p className="text-muted-foreground">{strings.empty.body}</p>
    </div>
  )
}
