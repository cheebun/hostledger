import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { LogOutIcon } from 'lucide-react'
import { apiFetch } from '@/api/client'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { z } from '@/lib/zod'
import { strings } from '@/strings'

/** Ends the session, drops every cached query and goes to /login. A 401 (already signed out) is handled by the
 * client's unauthorized hook. */
export function SignOutButton({ className }: { className?: string }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const signOut = useMutation({
    mutationFn: () => apiFetch('/api/auth/logout', z.unknown(), { method: 'POST' }),
    onSuccess: async () => {
      queryClient.clear()
      await navigate({ to: '/login' })
    },
  })
  return (
    <Button
      variant="ghost"
      className={cn('h-11 justify-start sm:h-11', className)}
      loading={signOut.isPending}
      onClick={() => signOut.mutate()}
    >
      <LogOutIcon aria-hidden="true" />
      {strings.signOut}
    </Button>
  )
}
