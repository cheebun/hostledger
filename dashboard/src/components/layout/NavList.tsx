import { Link } from '@tanstack/react-router'
import { nav } from '@/nav'
import { strings } from '@/strings'

/** Nav links shared by the sidebar and the mobile drawer; Link marks the active one with aria-current="page". */
export function NavList({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav aria-label={strings.frame.navLabel}>
      <ul className="flex flex-col gap-1">
        {nav.map(({ to, label, icon: Icon }) => (
          <li key={to}>
            <Link
              to={to}
              activeOptions={{ exact: to === '/' }}
              onClick={onNavigate}
              className="flex min-h-11 items-center gap-3 rounded-lg px-3 font-medium text-muted-foreground text-sm outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
            >
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0">{label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
