import { useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { countsQuery } from '@/catalogs/api'
import { activeOptions, navGroups, type NavEntry, type NavGroup } from '@/nav'
import { strings } from '@/strings'

const LINK_CLASS =
  'flex min-h-11 items-center gap-3 rounded-lg px-3 font-medium text-muted-foreground text-sm outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:text-foreground'

/** Nav links in their groups, shared by the sidebar and the mobile drawer; Link marks the entry of the current page
 * or of one of its sub-pages with aria-current="page". Catalog entries show their entry count. */
export function NavList({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav aria-label={strings.frame.navLabel} className="flex flex-col gap-4">
      {navGroups.map((group, i) => (
        <Group key={group.label ?? i} group={group} onNavigate={onNavigate} />
      ))}
    </nav>
  )
}

function Group({ group, onNavigate }: { group: NavGroup; onNavigate?: () => void }) {
  const headingId = useId()
  return (
    <div className="flex flex-col gap-1">
      {group.label && (
        <h2 id={headingId} className="px-3 font-medium text-muted-foreground text-xs">
          {group.label}
        </h2>
      )}
      <ul className="flex flex-col gap-1" aria-labelledby={group.label ? headingId : undefined}>
        {group.entries.map((entry) => (
          <li key={entry.to}>
            <EntryLink entry={entry} onNavigate={onNavigate} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function EntryLink({ entry, onNavigate }: { entry: NavEntry; onNavigate?: () => void }) {
  const { label, icon: Icon } = entry
  const content = (
    <>
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {entry.kind && <Count kind={entry.kind} />}
    </>
  )
  return entry.kind ? (
    <Link
      to="/catalogs/$kind"
      params={{ kind: entry.kind }}
      activeOptions={activeOptions(entry.to)}
      onClick={onNavigate}
      className={LINK_CLASS}
    >
      {content}
    </Link>
  ) : (
    <Link to={entry.to} activeOptions={activeOptions(entry.to)} onClick={onNavigate} className={LINK_CLASS}>
      {content}
    </Link>
  )
}

/** One query for every count (sidebar and drawer share the cache); nothing while loading or on error. */
function Count({ kind }: { kind: NonNullable<NavEntry['kind']> }) {
  const { data } = useQuery(countsQuery)
  if (!data) return null
  return (
    <>
      <span aria-hidden="true" data-slot="nav-count" className="shrink-0 text-xs tabular-nums">
        {data[kind]}
      </span>
      <span className="sr-only"> {strings.nav.entries(data[kind])}</span>
    </>
  )
}
