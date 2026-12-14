# Tasks: frontend-shell

Spec: [docs/spec/SPEC-frontend-shell.md](../docs/spec/SPEC-frontend-shell.md) · Plan: [tasks/plan.md](plan.md)

Definition of done for every task: `pnpm --dir dashboard typecheck`, `pnpm --dir dashboard test` (once it exists),
`pnpm --dir dashboard e2e` (once it exists), `make test && make lint` all green; no inline styles in markup; new
user-visible text only in `src/strings.ts`; exact versions from the spec table.

---

## Task 1: Playwright harness against core + fix React #418

**Description:** `playwright.config.ts` whose `webServer` runs the debug `hostledger-core` with
`HOSTLEDGER_DASHBOARD_DIR=dist/client`, a temp SQLite file and a free port; a shared fixture that fails a test on any
console error, page error or `securitypolicyviolation`, and an overflow assertion helper. Find and fix the cause of React
#418 on the placeholder page.

**Acceptance criteria:**
- [x] `/` at 320 and 1440 px: no overflow, no console error (React #418 gone), no CSP violation
- [x] Root cause of #418 written in the commit message and the spec's "React error #418" section

**Verification:**
- [x] `pnpm --dir dashboard e2e` green on chromium and webkit
- [x] Reintroducing a mismatch (temporarily) makes the test fail

**Dependencies:** None
**Files:** `dashboard/package.json`, `dashboard/playwright.config.ts`, `dashboard/e2e/fixtures.ts`, `dashboard/e2e/smoke.spec.ts`, `dashboard/src/routes/__root.tsx`
**Scope:** M

---

## Task 2: Tailwind v4, coss ui primitives, `cn()`

**Description:** `@tailwindcss/vite`, `src/styles.css` with coss ui tokens (light + dark) and base rules from the spec
(overflow-wrap, reduced motion, safe-area utilities); `components.json`; copy in coss ui Button, Sheet, Menu, Alert,
Separator; `src/lib/utils.ts`. Configure Base UI so it injects no `<style>` elements.

**Acceptance criteria:**
- [x] A temporary demo on `/` rendering each primitive (Sheet and Menu opened) passes the Task 1 fixture: zero CSP violations
- [x] `csp-hashes.mjs` still passes (no inline style in the shell); built CSS served from `/assets/`

**Verification:**
- [x] e2e green; `pnpm --dir dashboard build` clean

**Dependencies:** Task 1
**Files:** `dashboard/package.json`, `dashboard/vite.config.ts`, `dashboard/components.json`, `dashboard/src/styles.css`, `dashboard/src/lib/utils.ts`, `dashboard/src/components/ui/*`
**Scope:** M

---

## Task 3: Preferences store, no-flash theme, theme menu

**Description:** vitest setup; zustand `persist` store (`hostledger:prefs`, Zod-guarded); `public/theme-init.js`; 6 accent
presets in CSS; ThemeMenu (mode radio items + accent swatches with labels); `src/strings.ts`.

**Acceptance criteria:**
- [x] Store: garbage / wrong-shape `localStorage` → defaults (vitest)
- [x] Reload after choosing dark + `rose`: `.dark` and `data-accent="rose"` present at `DOMContentLoaded` (e2e)
- [x] `system` follows `prefers-color-scheme` changes live (e2e with emulated media)

**Verification:**
- [x] vitest + e2e green

**Dependencies:** Task 2
**Files:** `dashboard/vite.config.ts`, `dashboard/public/theme-init.js`, `dashboard/src/stores/preferences.ts(+test)`, `dashboard/src/components/layout/ThemeMenu.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/theme.spec.ts`
**Scope:** M

---

## Checkpoint A
- [x] All green; owner opens `make run` and tries the theme menu

---

## Task 4: App frame

**Description:** `/_app` layout with `beforeLoad` → `src/auth/gate.ts` (allow-all shortcut); `src/nav.ts`; AppFrame,
Sidebar (≥ lg), TopBar + MobileNav sheet (< lg), skip link, EmptyState; pages Dashboard/Servers/Domains/Services/Settings;
not-found (shows the path, wrapped) and error pages. Remove the Task 2 demo.

**Acceptance criteria:**
- [x] Every route renders in the frame; active item has `aria-current="page"`
- [x] Drawer: opens, traps focus, Escape and navigation close it, focus returns to the menu button
- [x] 300-character unknown path: not-found page, no overflow at 320 px

**Verification:**
- [x] e2e (routes at 320/1440, drawer flow) green

**Dependencies:** Task 3
**Files:** `dashboard/src/routes/*`, `dashboard/src/components/layout/{AppFrame,Sidebar,TopBar,MobileNav,EmptyState}.tsx`, `dashboard/src/nav.ts`, `dashboard/src/auth/gate.ts`, `dashboard/src/strings.ts`, `dashboard/e2e/frame.spec.ts`
**Scope:** L (many small files, one feature)

---

## Task 5: API client

**Description:** `apiFetch`, `ApiError`, request-header and unauthorized hooks, timeout; query client defaults and retry
policy; `ErrorEnvelope` and `Version` schemas; `QueryClientProvider` in the root.

**Acceptance criteria:**
- [x] vitest covers: 404 envelope, 422 with fields, non-JSON error body, schema mismatch, network error, timeout,
      retry policy (no retry on 4xx, ≤ 2 on 5xx/status 0, mutations none), header hook applied
- [x] Only same-origin `/api/...` paths accepted (absolute URLs rejected)

**Verification:**
- [x] vitest green; typecheck clean

**Dependencies:** Task 4
**Files:** `dashboard/src/api/{client,queryClient,schemas}.ts(+tests)`, `dashboard/src/routes/__root.tsx`
**Scope:** M

---

## Task 6: Core compatibility banner

**Description:** `__DASHBOARD_VERSION__` define; `isCompatible(dashboard, core)`; CompatBanner (incompatible,
session-dismissable) and unreachable Alert with Retry; `/api/version` refetch every 5 min.

**Acceptance criteria:**
- [x] vitest: version-pair table incl. `dev`, `0.0.0`, 0.x minor rule, 1.x major rule, malformed strings
- [x] e2e with mocked `/api/version`: compatible → none; incompatible → banner, dismiss survives navigation;
      500 → unreachable alert, Retry refetches

**Verification:**
- [x] vitest + e2e green

**Dependencies:** Task 5
**Files:** `dashboard/vite.config.ts`, `dashboard/src/lib/version.ts(+test)`, `dashboard/src/components/layout/CompatBanner.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/compat.spec.ts`
**Scope:** S

---

## Checkpoint B
- [x] Owner looks at the frame on desktop and a phone width (approved 2026-12-14)

---

## Task 7: Full e2e matrix

**Description:** Every route (list from `src/nav.ts` + not-found) × 320/360/390/768/1024/1440 × light/dark on chromium and
webkit: overflow, console, CSP; axe (no serious/critical); touch targets ≥ 44 × 44 at 360 px.

**Acceptance criteria:**
- [x] Route list derived from `src/nav.ts`, so a new nav entry is tested automatically
- [x] Suite runs in < 5 min locally

**Verification:**
- [x] `pnpm --dir dashboard e2e` green

**Dependencies:** Task 6
**Files:** `dashboard/e2e/matrix.spec.ts`, `dashboard/e2e/fixtures.ts`
**Scope:** M

---

## Task 8: CI `dashboard` job

**Description:** New job in `ci.yml`: pnpm install, typecheck, vitest, build, `cargo build` (debug core), Playwright with
browsers installed via `--with-deps chromium webkit`, report uploaded on failure only. Actions pinned by SHA.

**Acceptance criteria:**
- [x] Job green on the branch; Playwright report artifact on failure only

**Verification:**
- [x] CI run URL recorded here; actionlint clean: https://github.com/cheebun/hostledger/actions/runs/49238840728

**Dependencies:** Task 7
**Files:** `.github/workflows/ci.yml`
**Scope:** S

---

## Checkpoint C
- [x] CI green; spec Success Criteria 1–6 met; spec status → implemented
- [ ] Owner review; merge PR
