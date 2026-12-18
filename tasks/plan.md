# Implementation Plan: services — Part 1

Source spec: [docs/spec/SPEC-services.md](../docs/spec/SPEC-services.md) (approved 2026-12-18)
Previous plans (foundation, deploy, frontend-shell, auth, catalogs + pricing, servers Part 1 and Part 2 — complete;
servers Part 2 merged as PR #13 (c4e1db8) and released as 0.6.0 (89575d2), which closes its last Checkpoint C box):
see git history of this file.

## Overview

Part 1 of `services` (→ core 0.7.0, dashboard 0.7.0): migration `0006_services` (domains, misc services and their
label / IP tables), validation, repositories on the shared `attach` storage, `/api/domains` and `/api/misc` CRUD with
computed money, catalog usage and due-sweep registrations; in the dashboard the form sections and detail cards
generalised out of servers, the domain and misc create/edit forms, detail pages with delete, and one shared simple
list.

**Next plan (not tasked here): Part 2 (→ 0.8.0)** — the servers dense list and stat row made generic and used by
domains and misc, plus `GET /api/domains/stats` and `GET /api/misc/stats`.

## Architecture Decisions

- **One branch `services`, one draft PR**, rebase-merged. Tasks run **sequentially**: they share `Cargo.toml`,
  `src/lib.rs`, `src/http/mod.rs`, the migration sequence, `strings.ts`, the e2e setup and the matrix
  (AGENTS.md "Parallel Work").
- **Core first, then dashboard.** Tasks 1–4 core-only, 6–12 dashboard-only, Task 5 CI-only; no task and no commit
  mixes `crates/` and `dashboard/` (AGENTS.md "Releases"). One commit per task, ticks inside it. `tasks/` and `docs/`
  changes go in their own `docs:` commits.
- **Generalise first, behind the servers tests.** Task 1 (core) and Tasks 6–7 (dashboard) move the code servers keeps
  privately into shared modules before any domain or misc code exists. They change no behaviour: the existing servers
  Rust tests, vitest and e2e run unchanged (only import paths may move) and are the guard. A refactor that needs a
  servers test changed stops for a decision.
- **Shared core module** (`src/common.rs`): text / notes / labels / IPs / owned-since validation, catalog-id checks
  before the foreign key and FK-violation mapping, row readers (`price`, flags, dates), the price + computed-money
  JSON fields, list parameters and id parsing. `attach` already takes table descriptors; the new types add theirs.
- **Per-type modules, same shape as servers**: `src/domains/{model,repo,handlers}.rs`, `src/misc/{…}`;
  dashboard `src/domains/`, `src/misc/` (schemas, api, form) and shared `src/components/service/`.
- **Domain names** are validated, lower-cased and given a `suffix` in `domains::model`; the dashboard repeats the
  check from the same test cases (a shared case table in both test suites), so the form and the core agree.
- **Duplicate domain name**: checked before the insert; a unique violation from a concurrent insert maps to the same
  `422 fields.name`, never a 500.
- **e2e budget (spec decision 15)**: CI runs the e2e as 4 quarters in 2 jobs (2m57s and 3m41s at 89575d2, 5 min per
  job). Part 1 adds six matrix routes plus flows, about +35 %, which would push the second job past 5 min. Task 5,
  before any new route, moves to **3 jobs × 2 sixths** (1/6 + 6/6, 2/6 + 5/6, 3/6 + 4/6, so each job runs one
  chromium and one webkit sixth); no check is narrowed. Every later dashboard task records the slowest job's e2e step;
  past ≈ 4.5 min it goes to 4 jobs × 2 eighths before the next task.
- **No new dependencies.** No new coss ui component is expected; if one is needed, it is copied with the `shadcn`
  CLI and checked for `<style>`, and any added package stops the task.
- **e2e data**: the setup seeds one domain (253-char name, long NS names, IPv6, long notes) and one misc service
  (long name, no provider) through the API; the matrix adds their new / detail / edit routes.

## Task List

### Phase 1: Core
- [x] Task 1: shared `common` module extracted from servers (validation, catalog checks, row readers, money JSON, list params); servers tests unchanged (M)
- [x] Task 2: migration `0006_services` + `domains::model` (name / NS rules, lower-case, suffix) + `misc::model` (M)
- [x] Task 3: domain and misc repositories (transactional, duplicate-name mapping, batch lists) + usage and due registrations (M)
- [x] Task 4: `/api/domains` and `/api/misc` handlers with computed money, list params, auth / CSRF (M)

### Checkpoint A
- [x] `make test && make lint` green; curl walk-through (create both, duplicate domain any case, 422 fields, list, edit, 409 catalog guard across types, delete) in the PR

### Phase 2: Dashboard
- [x] Task 5: e2e budget — CI from 2 jobs × 2 quarters to 3 jobs × 2 sixths; times recorded (S)
- [x] Task 6: shared form parts extracted from the server form (Price section, Labels / IPs / Notes section, 422 mapping); servers vitest + e2e unchanged (M)
- [x] Task 7: shared detail parts extracted from the server detail page (Price / Labels / IPs / Notes cards, delete confirm) (S)
- [x] Task 8: domains form logic and API client: schemas, defaults (Annual), request mapping, name / NS check (S)
- [x] Task 9: domain form — create and edit routes, "Expires", 422 incl. duplicate name (M)
- [x] Task 10: domain detail + delete, shared simple list, matrix with the seeded domain (M)
- [x] Task 11: misc logic, API client and form — "No provider" picker option, create and edit routes (M)
- [x] Task 12: misc detail + delete, list, matrix with the seeded misc service (M)

### Checkpoint B
- [x] Browser QA pass (ego-browser subagent at 1440 / 1024 / 768 / 390 / 320, light + dark) of both lists, forms, detail pages and delete, plus a servers smoke check; owner looks

### Checkpoint C
- [x] CI green with every e2e job within 5 min; Part 1 Success Criteria (1–7, 10) met; spec status → "Part 1 implemented"
- [x] Owner review; merge PR (rebase); release (core 0.7.0, dashboard 0.7.0 expected)
  — PR #15 merged as 1a76f8e; release PR #16 merged as b242f4a; tags core-v0.7.0, dashboard-v0.7.0

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Generalising servers code changes servers behaviour (validation messages, JSON, form focus, detail layout) | High | Tasks 1, 6, 7 first, behaviour-free; servers Rust / vitest / e2e unchanged as the guard; a needed test change stops for a decision |
| CI e2e passes 5 min per job with six more routes | High | Task 5 before any route; slowest job recorded per task; 4 jobs × eighths as the next step |
| Unicode domain rules differ between core and form | Med | One case table (Unicode, `xn--`, trailing dot, 63/64 labels, 253/254 names, IPv4) in both test suites |
| Duplicate domain race returns a 500 | Med | Unique-violation mapping tested with a pre-inserted row bypassing the pre-check |
| Optional provider in `CatalogPicker` breaks the required pickers | Med | "No provider" only behind an explicit prop; servers and domain pickers covered by their existing e2e |
| Long domain names (253 chars, labels of 63) overflow at 320 px | Med | Seeded long values on new / detail / edit in the matrix; wrap with `overflow-wrap: anywhere` |
| Dialect differences in `0006_services` (BOOLEAN, UNIQUE) | Low | Two hand-written migrations; PG paths compile; PG run deferred to cluster deployment (known gap) |
| N+1 queries on the lists | Low | `attach` batch loading; query-count test per type |

## Open Questions

- None blocking.
