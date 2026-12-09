import { useRouterState } from '@tanstack/react-router'
import { MobileNav } from './MobileNav'
import { ThemeMenu } from './ThemeMenu'
import { nav } from '@/nav'
import { strings } from '@/strings'

/** Sticky top bar below lg: drawer button, page title, theme menu. */
export function TopBar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const title = nav.find((n) => n.to === pathname)?.label ?? strings.app.name
  return (
    <header className="sticky top-0 z-30 border-b bg-background pt-safe px-safe lg:hidden">
      <div className="flex h-14 items-center gap-2 px-2 children-min-w-0">
        <MobileNav />
        <p className="flex-1 truncate font-semibold">{title}</p>
        <ThemeMenu />
      </div>
    </header>
  )
}
