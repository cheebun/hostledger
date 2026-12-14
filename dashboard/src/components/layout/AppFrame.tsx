import type { MouseEvent, ReactNode } from 'react'
import { CompatBanner } from './CompatBanner'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'
import { strings } from '@/strings'

function skipToMain(e: MouseEvent<HTMLAnchorElement>) {
  // Focus directly: no #main in the URL, and WebKit does not always move focus on fragment links.
  e.preventDefault()
  document.getElementById('main')?.focus()
}

/** Sidebar (lg and up) or top bar + drawer (below), around the page content. */
export function AppFrame({ children }: { children: ReactNode }) {
  return (
    <>
      <a
        href="#main"
        onClick={skipToMain}
        className="sr-only z-50 rounded-lg bg-background font-medium ring-2 ring-ring focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:px-4 focus:py-3"
      >
        {strings.frame.skipToContent}
      </a>
      <Sidebar />
      <div className="flex min-h-dvh min-w-0 flex-col lg:ps-64">
        <TopBar />
        <div className="min-w-0 flex-1 px-safe pb-safe">
          <main
            id="main"
            tabIndex={-1}
            className="mx-auto w-full min-w-0 max-w-7xl px-4 py-6 outline-none children-min-w-0 md:px-6"
          >
            <CompatBanner />
            {children}
          </main>
        </div>
      </div>
    </>
  )
}
