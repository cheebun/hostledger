import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { LogOutIcon } from 'lucide-react'
import { ApiError, apiFetch } from '@/api/client'
import { sessionQuery } from '@/auth/gate'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { z } from '@/lib/zod'
import { strings } from '@/strings'

/** Ends the session, goes to /login and drops every other cached query. A 401 (already signed out) is handled by the
 * client's unauthorized hook; any other failure shows an inline error. */
export function SignOutButton({ className }: { className?: string }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const signOut = useMutation({
    mutationFn: () => apiFetch('/api/auth/logout', z.unknown(), { method: 'POST' }),
    onSuccess: async () => {
      // Cached as signed out first, so /login does not ask the core again.
      queryClient.setQueryData(sessionQuery.queryKey, null)
      await navigate({ to: '/login' })
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== sessionQuery.queryKey[0] })
    },
  })
  const failed = signOut.isError && !(signOut.error instanceof ApiError && signOut.error.status === 401)
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <Button
        variant="ghost"
        className="h-11 justify-start sm:h-11"
        loading={signOut.isPending}
        onClick={() => signOut.mutate()}
      >
        <LogOutIcon aria-hidden="true" />
        {strings.signOut}
      </Button>
      {failed && (
        <p role="alert" className="px-2 text-destructive-foreground text-xs">
          {strings.signOutFailed}
        </p>
      )}
    </div>
  )
}
