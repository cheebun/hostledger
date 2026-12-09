import { BoxesIcon, GlobeIcon, LayoutDashboardIcon, ServerIcon, SettingsIcon } from 'lucide-react'
import { strings } from '@/strings'

/** The single list of nav entries (sidebar, drawer, top bar title, e2e route list). */
export const nav = [
  { to: '/', label: strings.nav.dashboard, icon: LayoutDashboardIcon },
  { to: '/servers', label: strings.nav.servers, icon: ServerIcon },
  { to: '/domains', label: strings.nav.domains, icon: GlobeIcon },
  { to: '/services', label: strings.nav.services, icon: BoxesIcon },
  { to: '/settings', label: strings.nav.settings, icon: SettingsIcon },
] as const
