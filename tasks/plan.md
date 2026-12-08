# Implementation Plan: foundation

Source spec: [docs/spec/SPEC-foundation.md](../docs/spec/SPEC-foundation.md)
Module: `foundation` of [docs/spec/capability-map.md](../docs/spec/capability-map.md)
Task list: [tasks/todo.md](todo.md)

## Overview

Build the runnable skeleton: one Rust binary that loads `.env`, opens SQLite or PG via
sqlx `Any`, runs per-backend migrations, serves `/healthz`, a JSON `/api` stub and the
embedded TanStack Start SPA shell, with security-header middleware. No business features.

## Architecture Decisions

- **Two spikes first** (tasks 1–2). Both decide the shape of everything after them:
  - sqlx `Any` round-trip on both backends → if it fails, switch to two typed pools (spec Open Question 2).
  - TanStack Start SPA shell vs. strict CSP → build-time script hash, fallback nonce (spec Open Question 1).
  Spike code stays as regression tests, not thrown away.
- Workspace layout and commands exactly as the spec's Project Structure / Commands.
- `web/` in this module is a bare TanStack Start SPA (one placeholder route). coss ui, Tailwind theme,
  Query client, Zod schemas belong to `frontend-shell`.
- PG: code paths compiled, tests skip without `TEST_DATABASE_URL`. PG deferred until cluster deployment (decided 2026-12-08).

## Dependency Graph

```
0 repo init
└─ 1 spike: workspace + sqlx Any ──┬─ 3 config
                                   └─ 4 db (pool, perms, retry, migrations) ── 5 http core ──┐
   2 spike: web SPA + CSP ─────────────────────────────────────────────────── 6 SPA embed ──┤
                                                                               7 legal + CLI ┤
                                                                               8 make/dev/e2e ┘
```

Tasks 1 and 2 are independent (parallel). 3 can run beside 4. 6 and 7 can run in parallel after 5.

## Task List

### Phase 1: De-risk
- [x] Task 0: Repo init
- [x] Task 1: Spike — Cargo workspace + sqlx `Any` round-trip on SQLite and PG
- [x] Task 2: Spike — TanStack Start SPA build + CSP compatibility

### Checkpoint A: spike decisions (human review)

### Phase 2: Core skeleton
- [x] Task 3: Config loading and validation
- [x] Task 4: DB pool, SQLite file safety, PG retry, migrations
- [x] Task 5: HTTP core — router, error envelope, `/healthz`, middleware, graceful shutdown

### Checkpoint B: server runs on both backends

### Phase 3: Complete the module
- [x] Task 6: Embed SPA — assets, shell fallback, CSP hash
- [x] Task 7: CLI (`serve`, `version`)
- [x] Task 8: Makefile, Vite dev proxy, success-criteria run

### Checkpoint C: all spec Success Criteria met (human review)

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| sqlx `Any` mis-decodes bool/BIGINT/TEXT on one backend | High | Task 1 proves it before any real code; fallback design already in spec |
| SPA shell has inline scripts that change per build | Med | Task 2 inspects output; hash computed at build time by `build.rs`; nonce fallback |
| PG never run; PG deferred until cluster deployment (decided 2026-12-08) | Med | PG tests written but skip without `TEST_DATABASE_URL`; `Any` verdict is SQLite-only; first PG run happens in the `deploy` module |
| TypeScript 7 / Vite 8 incompatible with TanStack Start 1.170 | Med | Task 2 scaffolds with the official template first; pin whatever versions it accepts and record deviations in the spec |
| Rust 1.100 not installed locally | Low | Task 0 checks `rustup`; install stable |

## Open Questions

- None beyond the two spike questions, which Checkpoint A resolves.
