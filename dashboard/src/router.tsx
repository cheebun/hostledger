import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'
import { ErrorPage } from '@/components/layout/ErrorPage'

export function getRouter() {
  return createRouter({ routeTree, scrollRestoration: true, defaultErrorComponent: ErrorPage })
}
