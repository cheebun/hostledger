import type { ParsedLocation } from '@tanstack/react-router'

/** `beforeLoad` gate of the `/_app` layout: every page in the frame goes through it. */
export function requireSession(_ctx: { location: ParsedLocation }): void {
  // shortcut: no auth yet, the auth module replaces this
  return
}
