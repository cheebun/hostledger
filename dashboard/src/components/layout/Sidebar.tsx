import { NavList } from './NavList'
import { ThemeMenu } from './ThemeMenu'
import { strings } from '@/strings'

/** Fixed left sidebar, lg and up; display:none below, so it is out of the tab order and the a11y tree. */
export function Sidebar() {
  return (
    <aside className="fixed inset-y-0 start-0 z-30 hidden w-64 flex-col border-e bg-background pt-safe pb-safe pl-safe lg:flex">
      <div className="flex h-14 shrink-0 items-center px-5 font-bold text-lg">{strings.app.name}</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        <NavList />
      </div>
      <div className="flex shrink-0 items-center border-t px-3 py-2">
        <ThemeMenu />
      </div>
    </aside>
  )
}
