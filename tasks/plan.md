# Implementation Plan: auth

Source spec: [docs/spec/SPEC-auth.md](../docs/spec/SPEC-auth.md)
Previous plans (foundation, deploy, frontend-shell — complete, frontend-shell merged as PR #4): see git history of
this file.

## Overview

One owner account (first-run from env, `passwd` CLI), session cookie + CSRF for the dashboard, named API tokens for
scripts, login throttling with login log lines, and the dashboard's `/login` page filling the frontend-shell
auth seam.

## Architecture Decisions

- **Branch `auth`, draft PR to `master`**, rebase-merged like the earlier modules.
- **Backend first, contract fixed before UI.** Tasks 1–4 are core-only; tasks 5–6 dashboard-only. This also keeps
  release paths clean: no commit mixes `crates/` and `dashboard/` (AGENTS.md "Releases").
- **One commit per task**, task-list ticks inside that commit; no separate "mark done" commits.
- **Sequential.** Tasks 1–4 all touch `src/http/mod.rs` / `src/lib.rs`; 5–6 share `dashboard/src/routes` and the e2e
  harness.
- **Auth as an axum extractor + router layers**: a `Principal` (session or token) resolved once per request; public
  routes listed in one place; CSRF is a layer on the session-authenticated routes.
- **Hashes, not tokens, in the database** (sessions and API tokens: SHA-256 hex). bcrypt runs in `spawn_blocking`.

## Task List

### Phase 1: Core
- [x] Task 1: Migration `0002_auth`, users repository, first-run admin, `passwd`, bcrypt (incl. imported `$2y$`)
- [x] Task 2: Sessions — login / logout / session endpoints, cookie, `Principal`, protected `/api`, CSRF, login Origin check
- [x] Task 3: Throttling, client IP, login log lines
- [x] Task 4: API tokens (create / list / revoke, Bearer, `last_used_at`) and password change

### Checkpoint A
- [x] `make test && make lint` green; curl walk-through (login → cookie → CSRF → token → revoke → 401) in the PR

### Phase 2: Dashboard
- [x] Task 5: `/login` page, gate, CSRF header hook, `onUnauthorized`, sign-out, redirect sanitising (vitest)
- [x] Task 6: e2e signed in (setup project + `storageState`), `/login` in the matrix, auth flows

### Checkpoint B
- [x] Owner signs in and out at desktop and phone width with `make run` — QA pass with ego-browser at 1440 and 390 px on 2026-12-14, all 9 checks passed (owner asked for a subagent test)

### Checkpoint C
- [x] CI green; spec Success Criteria 1–6 met; spec status → implemented
- [ ] Owner review; merge PR

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| bcrypt cost 12 slow on small hosts (riscv64, arm/v7 under QEMU in CI) | Med | `spawn_blocking`; the limiter caps attempts; image smoke tests don't log in |
| `ON DELETE CASCADE` / unique index differences between SQLite and PG | Med | Same DDL shape in both dirs; PG tests compile, run when `TEST_DATABASE_URL` is set |
| Playwright matrix slower when every test must be signed in | Med | Sign in once in a setup project, reuse `storageState`; budget stays < 5 min |
| Generated first-run password printed to stderr lands in container logs | Low | Printed once; README + chart notes point to `admin.existingSecret` |
| Hand-written cookie parsing misses an edge case | Low | Tests: several cookies, quoted value, missing and duplicate cookie |

## Open Questions

- None blocking.
