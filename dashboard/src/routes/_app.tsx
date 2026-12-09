import { Outlet, createFileRoute } from '@tanstack/react-router'
import { AppFrame } from '@/components/layout/AppFrame'
import { requireSession } from '@/auth/gate'

export const Route = createFileRoute('/_app')({
  beforeLoad: (ctx) => requireSession(ctx),
  component: AppLayout,
})

function AppLayout() {
  return (
    <AppFrame>
      <Outlet />
    </AppFrame>
  )
}
