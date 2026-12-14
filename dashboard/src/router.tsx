import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'
import { createQueryClient } from '@/api/queryClient'
import { installSessionHooks } from '@/auth/gate'
import { ErrorPage } from '@/components/layout/ErrorPage'

export function getRouter() {
  // One query client per app instance; route gates reach it through the router context.
  const queryClient = createQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultErrorComponent: ErrorPage,
  })
  installSessionHooks(queryClient, router)
  return router
}
