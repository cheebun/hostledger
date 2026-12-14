# Spec: frontend-shell — V1

Status: implemented 2026-12-14; approved 2026-12-09
Module: `frontend-shell` ([capability map](capability-map.md)); builds on [SPEC-foundation](SPEC-foundation.md) and
[SPEC-core-dashboard](SPEC-core-dashboard.md). Owns everything under `dashboard/` except later modules' pages.

## Objective

Turn the placeholder dashboard into the frame every later module plugs into: a responsive app layout with
navigation, light/dark theme with accent colours, the API client (TanStack Query + Zod), the route-gating seam that
`auth` fills in, a core-compatibility banner, and the test harness that enforces the mobile no-overflow rule
(capability-map decision 6) on every route from now on.

After this module, `make run` → `http://127.0.0.1:8080` shows the hostledger frame: sidebar (desktop) or top bar +
drawer (phone), empty pages for Dashboard / Servers / Domains / Services / Settings, a working theme switch, and no
console errors.

## Tech Stack

Versions verified on npm 2026-12-09. Exact versions in `package.json` (lockfile-pinned frontend, as today).

| Package | Version | Note |
|---|---|---|
| @tanstack/react-start / react-router | 1.170.1 / 1.171.0 | already installed |
| react / react-dom | 19.3.1 | already installed |
| @tanstack/react-query | 5.108.7 | new |
| zustand | 5.1.0 | new — UI preferences only (theme, accent, nav state) |
| zod | 4.6.7 | new — API response schemas |
| tailwindcss / @tailwindcss/vite | 4.3.5 | new |
| @base-ui/react | 1.9.0 | new — primitives under coss ui |
| coss ui | registry (copied in via `shadcn` CLI 4.24.1, run with `pnpm dlx`, not a dependency) | components live in `src/components/ui/` |
| class-variance-authority / clsx / tailwind-merge | 0.7.1 / 2.1.1 / 3.7.3 | new — `cn()` and variants |
| lucide-react | 1.89.0 | new — icons (the set coss ui uses) |
| vite / @vitejs/plugin-react / typescript | 8.4.2 / 6.3.1 / 7.0.2 | vite bumped from 8.4.1 |
| vitest | 5.1.2 | new (dev) |
| @playwright/test / @axe-core/playwright | 1.65.2 / 4.14.1 | new (dev) |

No web fonts (system font stack). No other runtime dependency without approval.

## Layout and navigation

- **Routes** (TanStack file routes):
  - `/_app` — pathless layout: app frame + `beforeLoad` gate (see "Auth seam").
  - `/_app/` (Dashboard), `/_app/servers`, `/_app/domains`, `/_app/services`, `/_app/settings` — each an empty-state
    page ("Nothing here yet") until its module replaces it. One nav config (`src/nav.ts`) is the single list of entries.
  - Not-found page (shows the requested path, wrapped) and an error boundary page (message + "Reload"), both inside the frame.
- **≥ `lg` (1024 px)**: fixed left sidebar (logo, nav, theme menu at the bottom); content scrolls independently.
- **< `lg`**: sticky top bar (menu button, page title, theme menu); the menu button opens a left **Sheet** (coss ui on
  Base UI Dialog) with the same nav; it closes on navigation, Escape and backdrop tap; focus is trapped and returned.
- Active nav item marked (`aria-current="page"`). Skip link "Skip to content" as first focusable element.
- Content max width 1280 px, horizontal padding 16 px (< `md`) / 24 px; `env(safe-area-inset-*)` respected on the top
  bar, drawer and page padding.
- Global rules from decision 6, applied in base CSS: `overflow-wrap: anywhere` on text containers, `min-width: 0` on flex
  and grid children of the frame, 44 × 44 px minimum for every interactive element in the frame, `prefers-reduced-motion`
  disables drawer/menu transitions.

## Theme

- **Mode**: `light` / `dark` / `system` (default `system`), via a `.dark` class on `<html>` and Tailwind v4
  `@custom-variant dark`. coss ui tokens (CSS variables) for both modes in `src/styles.css`.
- **Accent**: 6 presets (`neutral` default, `blue`, `green`, `orange`, `rose`, `violet`) set by `data-accent` on `<html>`;
  each preset overrides the primary/ring tokens for both modes. Presets only — no free colour picker (no inline styles).
- **Storage**: zustand store with `persist` → `localStorage` key `hostledger:prefs` (`{mode, accent}`), validated with Zod
  on load (bad data → defaults). The `settings` module may later sync this to the server; the shell does not.
- **No flash**: `public/theme-init.js` (a static file, `script-src 'self'`, loaded blocking in `<head>`) applies class and
  attribute from `localStorage` before first paint. It never throws (try/catch → defaults).
- Theme menu (coss ui Menu): Light / Dark / System radio items + accent swatches with text labels.

## API client

- `src/api/client.ts`: `apiFetch<T>(path, schema, init?)` — same-origin `/api` only, `credentials: 'same-origin'`,
  `Accept: application/json`, JSON body helper, 15 s timeout (`AbortSignal.timeout`, combined with the caller's signal).
  - Non-2xx → `ApiError {status, message, fields?}` parsed from the `/api` error envelope (`{"error"}`, 422 `fields`);
    unparseable body → message `"HTTP <status>"`.
  - 2xx body validated with the given Zod schema; mismatch → `ApiError {status: 0, message: "unexpected response"}` and a
    `console.error` with the Zod issues (dev aid; no secrets ever pass through).
  - Network failure / timeout → `ApiError {status: 0, message: "cannot reach server" | "request timed out"}`.
  - Two hooks left for `auth`: `setRequestHeaders(fn)` (CSRF header) and `onUnauthorized(fn)` (401 handling). Default: none.
- `src/api/queryClient.ts`: `staleTime` 30 s, `refetchOnWindowFocus: true`, retry: never for 4xx, up to 2 times for
  status 0 / 5xx with backoff; mutations never retry.
- `src/api/schemas.ts`: Zod schemas for `ErrorEnvelope` and `Version` (`{name: "hostledger-core", version: string}`).
  Later modules add theirs next to their pages; the JSON contract itself stays in each module's spec.

## Core compatibility banner

- The dashboard version comes from `package.json` at build time (`define: __DASHBOARD_VERSION__`).
- On start the frame queries `GET /api/version` (no retry storm: query defaults above, refetch every 5 min).
- **Compatible** = same major, and same minor while major is `0`. `dev` / `0.0.0` on either side → treated as compatible.
- Incompatible → an Alert at the top of the content: "This dashboard (A.B.C) may not work with hostledger-core X.Y.Z.
  Install matching versions." Dismissable for the browser session (`sessionStorage`).
- Core unreachable / error → a different Alert: "Cannot reach hostledger-core." with a Retry button.

## Auth seam

`src/auth/gate.ts` exports `requireSession(ctx)` used by `/_app`'s `beforeLoad`. In this module it allows everything
(`// shortcut: no auth yet, auth module replaces this`). `auth` replaces the body (session query, redirect to `/login`,
`onUnauthorized` wiring). No login page here.

## React error #418

The current build logs React error #418 (hydration mismatch) on every load. Find the root cause (not suppress it — no
`suppressHydrationWarning` beyond `<html>` for the theme class) and fix it; the e2e suite asserts zero console errors.

Root cause (fixed in Task 1): in SPA mode TanStack Start prerenders only the root route, so the shell holds an empty
client-only placeholder where the root `<Outlet/>` goes; Start strips `ssr` from client route options, and the router's
initial load resolves `/` before React hydrates that Suspense boundary, so the client rendered `<h1>` against the
placeholder ("Hydration failed because the server rendered HTML didn't match the client"). Fix: `__root.tsx` wraps the
root `<Outlet/>` in `<ClientOnly>`, so the first client render matches the shell by construction; no warning is suppressed.

## CSP

The CSP does not change: `style-src 'self'` (no inline `<style>` elements) and hashed inline scripts only.
- React `style` props are applied through CSSOM and are allowed; `<style>` elements and `style=""` in the shell are not.
- Base UI must not inject `<style>` elements (use its CSP provider option to disable them; verify in Task 2).
- Every e2e page load fails on a `securitypolicyviolation` event.

## Commands

```bash
make run                                   # core :8080 serving dashboard/dist/client
pnpm --dir dashboard dev                   # Vite :3000, /api proxied to :8080
pnpm --dir dashboard test                  # vitest (unit)
pnpm --dir dashboard e2e                   # Playwright against the real core (webServer starts it)
pnpm --dir dashboard typecheck
```

## Project Structure (dashboard/)

```
public/theme-init.js
src/styles.css                    Tailwind v4 + coss ui tokens, accents, base rules
src/lib/utils.ts                  cn()
src/components/ui/*               coss ui (copied, owned by us)
src/components/layout/*           AppFrame, Sidebar, TopBar, MobileNav, ThemeMenu, CompatBanner, EmptyState
src/api/{client,queryClient,schemas}.ts
src/stores/preferences.ts         zustand theme/accent store
src/auth/gate.ts
src/nav.ts  src/strings.ts
src/routes/{__root,_app,_app.index,_app.servers,_app.domains,_app.services,_app.settings}.tsx
e2e/*.spec.ts  playwright.config.ts  components.json
```

## Testing Strategy

- **vitest** (`src/**/*.test.ts`): `apiFetch` (envelope parsing, 422 fields, schema mismatch, timeout, network error),
  retry policy, compatibility rule (table of version pairs), preferences store (Zod-guarded load, defaults on garbage).
- **Playwright** (chromium + webkit), against the real `hostledger-core` binary built from the repo with
  `HOSTLEDGER_DASHBOARD_DIR` pointing at the build, on a temp SQLite file:
  1. Every route (incl. a 300-character not-found path) × widths 320, 360, 390, 768, 1024, 1440 × light/dark:
     `scrollWidth <= clientWidth`, zero console errors, zero CSP violations.
  2. Mobile drawer: opens from the menu button, keyboard focus trapped, Escape closes and returns focus, navigation closes it.
  3. Theme: switch to dark + accent, reload → applied before first paint (class present at `DOMContentLoaded`), persists.
  4. Touch targets: every visible interactive element in the frame ≥ 44 × 44 px at 360 px width.
  5. axe-core: no serious/critical violations on every route, both modes.
  6. Compatibility banner: route-mocked `/api/version` (compatible, incompatible, 500) → no banner / banner / unreachable alert.
- CI: a `dashboard` job (vitest, typecheck, build, core debug build, Playwright with cached browsers) added to `ci.yml`;
  the dashboard image job keeps working unchanged.

## Boundaries

- **Always**: coss ui components for UI primitives (copy in what is needed, keep them in `src/components/ui/`); Tailwind
  classes only, no inline styles in markup; every new route covered by the e2e route list.
- **Ask first**: any runtime dependency not in the table; changing the CSP; adding a web font.
- **Never**: `'unsafe-inline'`; storing anything but UI preferences in `localStorage`; hiding overflow with
  `overflow-x: hidden` on `html`/`body` to make the test pass.

## Success Criteria

1. `make run` shows the frame at every route; desktop sidebar ≥ 1024 px, top bar + drawer below.
2. Theme mode and accent switch instantly, persist across reloads, no flash of the wrong theme.
3. All Playwright checks above green on chromium and webkit; vitest green; typecheck clean.
4. No React #418 (or any other console error) on any route.
5. Compat banner behaves per the three mocked cases.
6. CI green including the new `dashboard` job. The release PR bumps the dashboard (minor: `feat`); the `ci.yml` and
   Makefile changes also count for core under the path rule, so core gets a patch/minor bump too — expected.

## Out of Scope (Deferred)

- Login page, session handling, CSRF (→ `auth`); server-side preference sync (→ `settings`)
- Real page content (each module); dense-list card/table components (→ `servers`)
- i18n / translations (English only, decided 2026-12-09); PWA / offline

## Open Questions

1. ~~UI language~~ — resolved 2026-12-09: **English only**. All user-visible strings of the shell live in
   `src/strings.ts`; no i18n library.
2. **Nav entries for catalogs** (providers, locations, OS, labels): recommendation — under Settings as sub-pages (added by
   `catalogs`), not top-level nav, to keep the phone drawer short.
