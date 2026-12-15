import type { Accent, Mode } from '@/stores/preferences'

/** Every user-visible string in the shell. */
export const strings = {
  app: { name: 'hostledger' },
  /** Document title of a page: `<Page> · hostledger`. */
  pageTitle: (page: string) => `${page} · hostledger`,
  frame: {
    skipToContent: 'Skip to content',
    navLabel: 'Main',
    openNav: 'Open navigation',
    closeNav: 'Close navigation',
  },
  nav: {
    dashboard: 'Dashboard',
    servers: 'Servers',
    domains: 'Domains',
    services: 'Services',
    settings: 'Settings',
    catalogs: 'Catalogs',
    providers: 'Providers',
    locations: 'Locations',
    os: 'OS',
    labels: 'Labels',
    /** Screen-reader text of a catalog's count in the nav. */
    entries: (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'}`,
  },
  catalogs: {
    name: 'Name',
    add: 'Add',
    added: (name: string) => `Added ${name}.`,
    exists: (name: string) => `${name} already exists.`,
    renamed: (name: string) => `Renamed to ${name}.`,
    deleted: (name: string) => `Deleted ${name}.`,
    usedBy: (n: number) => `used by ${n}`,
    inUse: "Can't be deleted while in use.",
    inUseBy: (n: number) => `In use by ${n} ${n === 1 ? 'item' : 'items'}.`,
    rename: 'Rename',
    renameLabel: (name: string) => `Rename ${name}`,
    newName: (name: string) => `New name for ${name}`,
    save: 'Save',
    cancel: 'Cancel',
    delete: 'Delete',
    deleteLabel: (name: string) => `Delete ${name}`,
    deleteTitle: (name: string) => `Delete ${name}?`,
    deleteBody: 'This cannot be undone.',
    loadFailed: 'Could not load this catalog.',
    retry: 'Retry',
  },
  login: {
    title: 'Sign in',
    email: 'Email',
    password: 'Password',
    submit: 'Sign in',
    invalid: 'Invalid email or password.',
    tooMany: (seconds?: number) =>
      seconds === undefined ? 'Too many attempts. Try again later.' : `Too many attempts. Try again in ${seconds} seconds.`,
    failed: 'Sign-in failed. Try again.',
  },
  signOut: 'Sign out',
  signOutFailed: 'Sign-out failed. Try again.',
  empty: { body: 'Nothing here yet' },
  notFound: { title: 'Page not found', body: 'No page exists at this address:' },
  error: { title: 'Something went wrong', body: 'This page failed to load.', reload: 'Reload' },
  /** `ApiError` messages; the server's own `{"error"}` text is used when it sends one. */
  api: {
    cannotReach: 'cannot reach server',
    timedOut: 'request timed out',
    unexpected: 'unexpected response',
    httpStatus: (status: number) => `HTTP ${status}`,
  },
  compat: {
    incompatible: (dashboard: string, core: string) =>
      `This dashboard (${dashboard}) may not work with hostledger-core ${core}. Install matching versions.`,
    dismiss: 'Dismiss',
    unreachable: 'Cannot reach hostledger-core.',
    retry: 'Retry',
  },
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
