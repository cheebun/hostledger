import type { ReactNode } from 'react'
import { CSPProvider } from '@base-ui/react/csp-provider'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import appCss from '../styles.css?url'
import { ClientOnly, HeadContent, Outlet, Scripts, createRootRouteWithContext } from '@tanstack/react-router'
import { useThemeEffect } from '@/stores/preferences'
import { AppFrame } from '@/components/layout/AppFrame'
import { NotFound } from '@/components/layout/NotFound'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      { title: 'hostledger' },
    ],
    links: [{ rel: 'stylesheet', href: appCss }],
    // Blocking and external (script-src 'self', no hash): applies the saved theme before first paint.
    scripts: [{ src: '/theme-init.js' }],
  }),
  component: RootComponent,
  notFoundComponent: () => (
    <AppFrame>
      <NotFound />
    </AppFrame>
  ),
})

function RootComponent() {
  useThemeEffect()
  const { queryClient } = Route.useRouteContext()
  return (
    <RootDocument>
      {/* SPA shell: routes below the root are never prerendered, so the first client render must not render
          them either, or a route that finished loading before hydration mismatches the shell (React #418). */}
      <ClientOnly>
        <QueryClientProvider client={queryClient}>
          {/* Strict CSP (style-src 'self'): Base UI must not render inline <style>; styles.css carries its rule. */}
          <CSPProvider disableStyleElements>
            <Outlet />
          </CSPProvider>
        </QueryClientProvider>
      </ClientOnly>
    </RootDocument>
  )
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    // theme-init.js sets class and data-accent on <html> before hydration.
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
