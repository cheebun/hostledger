# Implementation Plan: frontend-shell

Source spec: [docs/spec/SPEC-frontend-shell.md](../docs/spec/SPEC-frontend-shell.md)
Previous plans (foundation, deploy — complete): see git history of this file.

## Overview

Replace the placeholder dashboard with the app frame: Tailwind v4 + coss ui theme (light/dark/system, 6 accents),
responsive layout (sidebar ≥ 1024 px, top bar + drawer below), empty pages for the five nav entries, API client with
Zod validation, core-compatibility banner, the auth seam, and an e2e harness that checks every route at six widths for
overflow, console errors, CSP violations, accessibility and touch-target size.

## Architecture Decisions

- **Branch `frontend-shell`, draft PR to `master`**, like deploy. The e2e suite runs locally too (Playwright browsers
  install locally; no Docker needed) and in CI.
- **Harness first.** Task 1 builds the Playwright harness against the real core binary and fixes React #418 on the
  placeholder page, so every later task is checked by it (zero console errors, zero CSP violations, no overflow).
- **CSP risk second.** Task 2 brings in Tailwind + coss ui + Base UI and proves the strict CSP holds (no injected `<style>`)
  before any layout is built on them.
- **One agent at a time in `dashboard/`.** Almost every task touches `src/routes/`, `styles.css` or `package.json`;
  parallel work would mean constant conflicts. Tasks run sequentially.
- **Strings in one file** (`src/strings.ts`), English only (decided 2026-12-09).

## Task List

### Phase 1: Harness and primitives
- [x] Task 1: Playwright harness against core + fix React #418
- [x] Task 2: Tailwind v4, coss ui primitives, `cn()`, CSP-safe Base UI
- [x] Task 3: Preferences store, no-flash theme init, theme menu (+ vitest setup)

### Checkpoint A
- [ ] Harness green on the placeholder; theme switch works; owner look at `make run`

### Phase 2: Frame
- [ ] Task 4: App frame — routes, nav, sidebar, top bar, drawer, empty/404/error pages, auth seam
- [ ] Task 5: API client, query client, schemas (vitest)
- [ ] Task 6: Core compatibility banner

### Checkpoint B
- [ ] Owner look at desktop and phone widths

### Phase 3: Hardening
- [ ] Task 7: Full e2e matrix (routes × widths × modes × chromium/webkit, axe, touch targets)
- [ ] Task 8: CI `dashboard` job

### Checkpoint C
- [ ] CI green, spec Success Criteria 1–6 met, owner review, merge PR

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Base UI or a coss component injects `<style>` or sets `style=""` in markup | High | Task 2 checks with the CSP-violation listener before layout work; Base UI CSP provider; replace a component rather than relax CSP (ask first) |
| React #418 root cause is in TanStack Start's SPA shell, not our code | Med | Task 1 isolates it on the placeholder; if it needs an upstream fix, stop and report with a minimal reproduction |
| WebKit on Linux CI differs from Safari | Low | Accepted; the e2e checks are layout/console level, not pixel |
| e2e matrix (7 routes × 6 widths × 2 modes × 2 browsers) is slow | Med | One page per context, `setViewportSize` across widths; parallel workers; budget < 5 min |
| coss ui registry / shadcn CLI output changes between runs | Low | Components are copied into the repo and reviewed once; the CLI never runs in CI |

## Open Questions

- None blocking. Catalog pages under Settings (spec Open Question 2) only matter for the `catalogs` module.
