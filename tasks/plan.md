# Implementation Plan: servers — Part 1

Source spec: [docs/spec/SPEC-servers.md](../docs/spec/SPEC-servers.md) (approved 2026-12-17)
Previous plans (foundation, deploy, frontend-shell, auth, catalogs + pricing — complete; catalogs + pricing merged as
PR #9, released as 0.4.0): see git history of this file.

## Overview

Part 1 of `servers` (→ core 0.5.0, dashboard 0.5.0): migration `0005_servers`, validation, repository with the shared
label / IP storage, `/api/servers` CRUD with computed money, the catalog and due-sweep registrations; in the dashboard
the coss ui primitives still missing, the `CatalogPicker`, the price form components, the server create/edit form
(Flash ⇒ Promo, disks, labels, IPs, notes), the detail page with delete, and a simple list.

**Next plan (not tasked here): Part 2 (→ 0.6.0)** — dense list (search, sort, status tabs, column chooser,
drag-resize, short-hostnames toggle) and the stat row with `GET /api/servers/stats`.

## Architecture Decisions

- **One branch `servers`, one draft PR**, rebase-merged. Tasks run **sequentially**: they share `Cargo.toml`,
  `src/lib.rs`, `src/http/mod.rs`, the migration sequence, `strings.ts` and `nav.ts` (AGENTS.md "Parallel Work").
- **Core first, then dashboard.** Tasks 1–3 core-only, 4–8 dashboard-only; no task and no commit mixes `crates/` and
  `dashboard/` (AGENTS.md "Releases"). One commit per task, ticks inside it. `tasks/` and `docs/` changes go in their
  own `docs:` commits.
- **Validation is pure, storage is transactional.** `servers::model` turns a request into a validated value (no DB);
  `servers::repo` writes server row + disks + labels + IPs in one transaction and maps unknown catalog ids to
  `fields.*` before the foreign key can fail.
- **Shared label / IP code from day one**: `attach` takes a compile-time table descriptor
  (`server_labels` / `server_ips` now; `services` adds its own descriptors). No polymorphic owner column.
- **Batch loading**: list = one query for the page, one each for labels, IPs and disks (`IN ($1..$n)` built from the
  page's ids), one for rates. A test counts queries.
- **Risky UI first**: Task 4 brings in Combobox / Select / Checkbox / Switch / Textarea and builds the `CatalogPicker`
  on a real `/servers/new` route (Server section only, no save yet), so CSP and the phone sheet are proven before the
  form is built on them. No test-only pages.
- **No new dependencies.** coss ui components are copied in with the `shadcn` CLI (registry, not a dependency); they
  only need `@base-ui/react`, already installed. If the CLI tries to add a package, stop and ask.
- **e2e data**: a setup step seeds one server with long values through the API; the matrix adds `/servers/new`,
  `/servers/<id>` and `/servers/<id>/edit` for it.

## Task List

### Phase 1: Core
- [x] Task 1: migration `0005_servers` + `servers::model` validation (incl. Flash ⇒ Promo, IP canonical form, initial price refused on create) + pricing error keys renamed to API names (M)
- [x] Task 2: `attach` (labels / IPs) + `servers::repo` (transactional create / update / delete, batch list) + usage and due registrations (M)
- [x] Task 3: `/api/servers` handlers with computed money, list params, auth / CSRF (M)

### Checkpoint A
- [x] `make test && make lint` green; curl walk-through (create, flash ⇒ promo, 422 fields, list, edit, 409 catalog guard, delete) in the PR

### Phase 2: Dashboard
- [x] Task 4: coss ui primitives (CSP-checked) + `CatalogPicker` on `/servers/new` (Server section) (M)
- [x] Task 5: price form components + `formatMoney` / amount parsing (M)
- [x] Task 6: server form logic and API client: schemas, defaults, request mapping, Flash ⇒ Promo, size units, IP check (S)
- [x] Task 7: full server form — create and edit routes, disks, labels, IPs, notes, 422 mapping (M)
- [x] Task 8: detail page + delete, simple list, matrix with the seeded server (M)

### Checkpoint B
- [x] Browser QA pass (ego-browser subagent, desktop + phone, light + dark) of list, form, detail; owner looks (owner passed 2026-12-18)

### Checkpoint C
- [x] CI green; Part 1 Success Criteria (1–7, 10) met; spec status → "Part 1 implemented"
- [ ] Owner review; merge PR (rebase); release (core 0.5.0, dashboard 0.5.0 expected)

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Base UI Combobox / Select inject `<style>` or need inline styles under the strict CSP | High | Task 4 first; every e2e load fails on `securitypolicyviolation`; Base UI CSP provider disables style elements; React `style` props only |
| Picker on phones: full-height sheet, on-screen keyboard, focus return, 44 px targets | High | Built in Task 4 with e2e at 320 / 390 px on chromium and webkit before the form depends on it |
| Long form overflows at 320 px (disk rows, IPv6 chips, 253-char hostname) | Med | Single column below `lg`; disk rows wrap; seeded long values run through the matrix on new / detail / edit |
| Dialect differences in `0005_servers` (BOOLEAN + CHECK on PG, INTEGER on SQLite) | Med | Two hand-written migrations; PG paths compile; PG run stays deferred to cluster deployment (known gap) |
| Matrix grows by 3 routes × 6 widths × 2 modes × 2 browsers | Med | Same per-route shape; measure in Task 8; budget < 5 min |
| N+1 queries on the list | Low | Batch loading; a test asserts the query count does not grow with the page size |
| Full-replace `PUT` recreates disk / IP rows (new ids) | Low | Accepted in the spec; whois (`extras`) is keyed by address, not row id |

## Open Questions

- None blocking.
