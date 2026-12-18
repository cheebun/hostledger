import { useEffect } from 'react'
import { z } from '@/lib/zod'
import { create } from 'zustand'
import { persist, type PersistStorage } from 'zustand/middleware'

// public/theme-init.js repeats STORAGE_KEY, MODES and ACCENTS by hand (it runs before the bundle);
// preferences.test.ts runs it against this module so the two cannot drift apart.
export const STORAGE_KEY = 'hostledger:prefs'
export const MODES = ['light', 'dark', 'system'] as const
export const ACCENTS = ['neutral', 'blue', 'green', 'orange', 'rose', 'violet'] as const

export type Mode = (typeof MODES)[number]
export type Accent = (typeof ACCENTS)[number]
export type Prefs = { mode: Mode; accent: Accent }

export const DEFAULT_PREFS: Prefs = { mode: 'system', accent: 'neutral' }

// Each unknown field falls back to its default; anything that is not an object falls back entirely.
const PrefsSchema = z
  .object({
    mode: z.enum(MODES).catch(DEFAULT_PREFS.mode),
    accent: z.enum(ACCENTS).catch(DEFAULT_PREFS.accent),
  })
  .catch(DEFAULT_PREFS)

export function parsePrefs(value: unknown): Prefs {
  return PrefsSchema.parse(value)
}

/**
 * localStorage for zustand `persist`. It can be missing (prerender), disabled (throws on access), full, or hold
 * garbage: none of it may throw. What it returns is unchecked; each store validates it in `merge`.
 */
export function guardedStorage<T>(): PersistStorage<T> {
  return {
    getItem(name) {
      try {
        return JSON.parse(window.localStorage.getItem(name) ?? 'null')
      } catch {
        return null
      }
    },
    setItem(name, value) {
      try {
        window.localStorage.setItem(name, JSON.stringify(value))
      } catch {
        // Not persisted; the choice still applies for this page view.
      }
    },
    removeItem(name) {
      try {
        window.localStorage.removeItem(name)
      } catch {
        // Nothing to remove.
      }
    },
  }
}

type PreferencesState = Prefs & {
  setMode: (mode: Mode) => void
  setAccent: (accent: Accent) => void
}

export const usePreferences = create<PreferencesState>()(
  persist(
    (set) => ({
      ...DEFAULT_PREFS,
      setMode: (mode) => set({ mode }),
      setAccent: (accent) => set({ accent }),
    }),
    {
      name: STORAGE_KEY,
      storage: guardedStorage<Prefs>(),
      version: 0,
      partialize: ({ mode, accent }) => ({ mode, accent }),
      // Any stored version is accepted as-is; merge validates it (without this zustand logs a console error).
      migrate: (state) => state as Prefs,
      merge: (persisted, current) => ({ ...current, ...parsePrefs(persisted) }),
    },
  ),
)

export function isDark(mode: Mode, systemDark: boolean): boolean {
  return mode === 'dark' || (mode === 'system' && systemDark)
}

export function applyTheme(prefs: Prefs, systemDark: boolean, root: Element = document.documentElement): void {
  root.classList.toggle('dark', isDark(prefs.mode, systemDark))
  root.setAttribute('data-accent', prefs.accent)
}

/** Keeps `<html>` in sync with the store and, in `system` mode, with the OS colour scheme. */
export function useThemeEffect(): void {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    // Reads the store directly rather than through render, so the pre-hydration snapshot never reaches <html>.
    const apply = () => applyTheme(usePreferences.getState(), media.matches)
    apply()
    const unsubscribe = usePreferences.subscribe(apply)
    media.addEventListener('change', apply)
    return () => {
      unsubscribe()
      media.removeEventListener('change', apply)
    }
  }, [])
}
