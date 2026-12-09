import type { Accent, Mode } from '@/stores/preferences'

/** Every user-visible string in the shell. */
export const strings = {
  theme: {
    menu: 'Theme',
    mode: 'Mode',
    accent: 'Accent',
    modes: { light: 'Light', dark: 'Dark', system: 'System' } satisfies Record<Mode, string>,
    accents: {
      neutral: 'Neutral',
      blue: 'Blue',
      green: 'Green',
      orange: 'Orange',
      rose: 'Rose',
      violet: 'Violet',
    } satisfies Record<Accent, string>,
  },
} as const
