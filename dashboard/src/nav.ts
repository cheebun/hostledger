import {
  BoxesIcon,
  Building2Icon,
  CpuIcon,
  GlobeIcon,
  LayoutDashboardIcon,
  MapPinIcon,
  ServerIcon,
  SettingsIcon,
  TagIcon,
  type LucideIcon,
} from 'lucide-react'
import { strings } from '@/strings'

export const CATALOG_KINDS = ['providers', 'locations', 'os', 'labels'] as const
export type CatalogKind = (typeof CATALOG_KINDS)[number]

type MainEntry = {
  to: '/' | '/servers' | '/domains' | '/services' | '/settings'
  label: string
  icon: LucideIcon
  kind?: undefined
}
type CatalogEntry = { to: `/catalogs/${CatalogKind}`; label: string; icon: LucideIcon; kind: CatalogKind }
export type NavEntry = MainEntry | CatalogEntry
export type NavGroup = { label?: string; entries: readonly NavEntry[] }

const CATALOG_ICONS: Record<CatalogKind, LucideIcon> = {
  providers: Building2Icon,
  locations: MapPinIcon,
  os: CpuIcon,
  labels: TagIcon,
}

/** The nav, in groups: the single source for the sidebar, the drawer, the top bar title and the e2e route list. */
export const navGroups: readonly NavGroup[] = [
  {
    entries: [
      { to: '/', label: strings.nav.dashboard, icon: LayoutDashboardIcon },
      { to: '/servers', label: strings.nav.servers, icon: ServerIcon },
      { to: '/domains', label: strings.nav.domains, icon: GlobeIcon },
      { to: '/services', label: strings.nav.services, icon: BoxesIcon },
      { to: '/settings', label: strings.nav.settings, icon: SettingsIcon },
    ],
  },
  {
    label: strings.nav.catalogs,
    entries: CATALOG_KINDS.map((kind) => ({
      to: `/catalogs/${kind}` as const,
      label: strings.nav[kind],
      icon: CATALOG_ICONS[kind],
      kind,
    })),
  },
]

/** Every entry of every group, in order. */
export const nav: readonly NavEntry[] = navGroups.flatMap((g) => g.entries)

/** Router `activeOptions` of a nav entry: active on its own path and every sub-page (`/servers/12` → Servers);
 * `/` would prefix every path, so it is active on itself only. */
export const activeOptions = (to: NavEntry['to']) => ({ exact: to === '/' })

/** The nav entry of a catalog kind, or undefined for a path segment that is not one. */
export const catalogEntry = (kind: string): CatalogEntry | undefined =>
  nav.find((n): n is CatalogEntry => n.kind === kind)
