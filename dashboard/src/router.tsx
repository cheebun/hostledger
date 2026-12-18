import { createRouter, parseSearchWith, stringifySearchWith } from '@tanstack/react-router'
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
    // Plain query strings: `?q=1` stays `?q=1` instead of the default `?q=%221%22`. Numbers and booleans still come
    // back typed (the decoder does that), so schemas accept them; no search param holds an object.
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
  })
  installSessionHooks(queryClient, router)
  return router
}
