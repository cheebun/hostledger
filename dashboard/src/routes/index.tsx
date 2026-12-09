import { createFileRoute } from '@tanstack/react-router'
import { InfoIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ThemeMenu } from '@/components/layout/ThemeMenu'
import { Button } from '@/components/ui/button'
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '@/components/ui/menu'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'

export const Route = createFileRoute('/')({
  component: Home,
})

// Temporary primitives demo for the CSP check (e2e/primitives.spec.ts); Task 4 replaces it with the app frame.
function Home() {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 p-4 md:p-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="font-bold text-2xl">hostledger</h1>
        {/* Temporary: Task 4 moves the theme menu into the app frame. */}
        <ThemeMenu />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button>Default</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="outline">Outline</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="destructive">Destructive</Button>
        <Button variant="link">Link</Button>
      </div>
      <Alert variant="info">
        <InfoIcon />
        <AlertTitle>Primitives demo</AlertTitle>
        <AlertDescription>
          Temporary page with a very long unbroken value: server-0123456789-abcdefghijklmnopqrstuvwxyz.example.com
        </AlertDescription>
      </Alert>
      <Separator />
      <div className="flex flex-wrap gap-2">
        <Menu>
          <MenuTrigger render={<Button variant="outline" />}>Open menu</MenuTrigger>
          <MenuPopup>
            <MenuItem>Edit</MenuItem>
            <MenuItem>Duplicate</MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive">Delete</MenuItem>
          </MenuPopup>
        </Menu>
        <Sheet>
          <SheetTrigger render={<Button variant="outline" />}>Open sheet</SheetTrigger>
          <SheetPopup side="left">
            <SheetHeader>
              <SheetTitle>Navigation</SheetTitle>
              <SheetDescription>Sheet demo.</SheetDescription>
            </SheetHeader>
            <SheetPanel>
              <p>Sheet content.</p>
            </SheetPanel>
          </SheetPopup>
        </Sheet>
      </div>
    </main>
  )
}
