import { useState } from 'react'
import { MenuIcon } from 'lucide-react'
import { NavList } from './NavList'
import { SignOutButton } from './SignOutButton'
import { Button } from '@/components/ui/button'
import { Sheet, SheetHeader, SheetPanel, SheetPopup, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { strings } from '@/strings'

/** Left drawer with the nav, below lg. Base UI Dialog traps focus, closes on Escape and backdrop, and returns
 * focus to the trigger; following a link closes it too. */
export function MobileNav() {
  const [open, setOpen] = useState(false)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        aria-label={strings.frame.openNav}
        render={<Button className="size-11 sm:size-11" size="icon" variant="ghost" />}
      >
        <MenuIcon aria-hidden="true" />
      </SheetTrigger>
      <SheetPopup
        side="left"
        className="max-w-72 pt-safe pb-safe pl-safe"
        closeProps={{ 'aria-label': strings.frame.closeNav, className: 'absolute end-2 top-2 size-11 sm:size-11' }}
      >
        <SheetHeader>
          <SheetTitle>{strings.app.name}</SheetTitle>
        </SheetHeader>
        <SheetPanel className="px-3">
          <NavList onNavigate={() => setOpen(false)} />
          <SignOutButton className="mt-4 w-full" />
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  )
}
