import { SunMoonIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@/components/ui/menu'
import { cn } from '@/lib/utils'
import { ACCENTS, MODES, usePreferences, type Accent, type Mode } from '@/stores/preferences'
import { strings } from '@/strings'

// Literal class names so Tailwind emits them; each swatch shows the preset's primary in the current mode (styles.css).
const SWATCH: Record<Accent, string> = {
  neutral: 'bg-neutral-800 dark:bg-neutral-100',
  blue: 'bg-blue-600 dark:bg-blue-400',
  green: 'bg-green-700 dark:bg-green-400',
  orange: 'bg-orange-700 dark:bg-orange-400',
  rose: 'bg-rose-700 dark:bg-rose-400',
  violet: 'bg-violet-600 dark:bg-violet-400',
}

export function ThemeMenu() {
  const mode = usePreferences((s) => s.mode)
  const accent = usePreferences((s) => s.accent)
  const setMode = usePreferences((s) => s.setMode)
  const setAccent = usePreferences((s) => s.setAccent)

  return (
    <Menu>
      <MenuTrigger
        aria-label={strings.theme.menu}
        render={<Button className="size-11 sm:size-11" size="icon" variant="ghost" />}
      >
        <SunMoonIcon aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>{strings.theme.mode}</MenuGroupLabel>
          <MenuRadioGroup value={mode} onValueChange={(v: Mode) => setMode(v)}>
            {MODES.map((m) => (
              <MenuRadioItem key={m} value={m} className="min-h-11">
                {strings.theme.modes[m]}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{strings.theme.accent}</MenuGroupLabel>
          <MenuRadioGroup value={accent} onValueChange={(v: Accent) => setAccent(v)}>
            {ACCENTS.map((a) => (
              <MenuRadioItem key={a} value={a} className="min-h-11">
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className={cn('size-3 shrink-0 rounded-full', SWATCH[a])} />
                  {strings.theme.accents[a]}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  )
}
