# Implementation Plan: services — Part 2

Source spec: [docs/spec/SPEC-services.md](../docs/spec/SPEC-services.md) (approved 2026-12-18; Part 2 lead defaults
16–24 added 2026-12-19)
Previous plans (foundation, deploy, frontend-shell, auth, catalogs + pricing, servers Part 1 and Part 2, services
Part 1 — complete; services Part 1 merged as PR #15 (1a76f8e) and released as 0.7.0 (b242f4a), which closes its last
Checkpoint C box): see git history of this file.

## Overview

Part 2 of `services` (→ core 0.8.0, dashboard 0.8.0): `GET /api/domains/stats` and `GET /api/misc/stats` in the core;
in the dashboard the servers dense list, column chooser, list preferences, URL search state and stat row made
generic, then used by `/domains` and `/services` in place of the Part 1 `SimpleList`, which is deleted. Success
Criteria 8, 9 and 10 (Part 2 half).

## Architecture Decisions

- **One branch `services-part2`, one draft PR**, rebase-merged. Tasks run **sequentially**: they share
  `src/common.rs`, `strings.ts`, the e2e setup, `service-lists.spec.ts` and the matrix (AGENTS.md "Parallel Work").
- **Core first, then dashboard.** Tasks 1–2 core-only, 3–12 dashboard-only, Task E CI-only; no task and no commit
  mixes `crates/` and `dashboard/` (AGENTS.md "Releases"). One commit per task, ticks inside it. `tasks/` and `docs/`
  changes go in their own `docs:` commits.
- **Generalise first, behind the servers tests.** Task 1 (core) and Tasks 3–6 (dashboard) move servers code into
  shared modules before any domain or misc list exists. They change no behaviour: `servers_*.rs`,
  `servers/list.test.ts`, `servers/listPrefs.test.ts`, `servers-list.spec.ts` and the matrix run unedited and are the
  guard. A refactor that needs a servers test changed stops for a decision.
- **Servers modules keep their exports.** `servers/list.ts`, `listPrefs.ts`, `ServerList.tsx`, `ListToolbar.tsx`,
  `StatRow.tsx` become thin instances of the generic code and still export what their tests and routes import
  (`COLUMNS`, `compare`, `matches`, `tabCounts`, `ListSearch`, `parseListPrefs`, `useListPrefs`, `LIST_PREFS_KEY`,
  `DEFAULT_LIST_PREFS`, `ServerFlags`, …). The servers stored shape `{visible, widths, shortHostnames}` and key stay,
  so saved choices survive (spec decision 19).
- **Generic list code** in `dashboard/src/components/list/`: `list.ts` (min / max width, column type, comparator from
  a sort-key table with name-then-id ties, substring search over a field getter, status tabs and counts, the
  `?status=&q=&sort=&dir=` schema built from the sortable ids), `listPrefs.ts` (zustand `persist` store factory: key,
  columns, always-on column, optional extra fields that Reset leaves alone), `DenseList.tsx` (table with resize
  handles, sortable headers, frame scroll; cards through a render prop), `ColumnChooser.tsx`, `StatRow.tsx` (query +
  entries + grid classes), `FilteredList.tsx` (tabs, search with `useSearchText`, toolbar slot, new button, loading /
  error / empty states).
- **Shared service-type list parts** in `dashboard/src/components/service/`: `ServiceList.tsx` (cells common to domains
  and misc — name link, price, due date, labels, IPs, yearly, discount, owned since — the card, and the Inactive /
  Auto-renew flags), `stats.ts` (the stats Zod schema without Keep and its Total · Active · Monthly · Yearly entries).
  Per type only its own columns: `domains/list.ts` + `DomainList.tsx` (registrar, suffix, nameservers),
  `misc/list.ts` + `MiscList.tsx` (provider or "None").
- **Core stats**: the active-recurring price query and the convert-and-sum loop move from servers into `common.rs`,
  taking the table; domains and misc repos add `stats` (counts + prices, two statements whatever the row count),
  handlers return the servers JSON without `keep`. `/api/{type}/stats` is a literal route next to `/api/{type}/{id}`;
  a test proves `stats` is never read as an id.
- **e2e data**: `auth.setup.ts` seeds read-only domain and misc list datasets (one run tag, like servers) that every
  sort key, tab, search field and the not-converted note can tell apart: active / inactive, `one_time`, a currency
  without a rate, auto-renew on and off, suffixes that sort differently from names, a misc service with no provider,
  a 63-character label and long values. The list checks for both types live in one parametrised
  `e2e/service-lists.spec.ts` (`servers-list.spec.ts` stays untouched).
- **e2e budget (spec decision 24)**: CI runs 3 jobs × 2 sixths; the slowest e2e step was 3m35s at 1791ed6. Part 2
  adds about 14 list checks per type × 2 types × 2 browsers plus an every-column matrix pass per type, estimated
  +25–35 %, i.e. close to 4.5 min. Every dashboard task records the slowest job's e2e step; once it passes ≈ 4.5 min,
  **Task E** (4 jobs × 2 eighths: 1/8 + 8/8, 2/8 + 7/8, 3/8 + 6/8, 4/8 + 5/8, so each job runs one chromium and one
  webkit eighth) runs before the next task. No check is narrowed.
- **No new dependencies; no new coss ui component expected.** Any added package stops the task.

## Task List

### Phase 1: Core
- [x] Task 1: shared stats in `common` (active-recurring prices by table, convert-and-sum); servers tests unchanged (S)
- [x] Task 2: `GET /api/domains/stats` and `GET /api/misc/stats` (repo + handler + tests) (M)

### Checkpoint A
- [x] `make test && make lint` green; curl walk-through (both stats empty, seeded, missing rate, signed out) in the PR

### Phase 2: Dashboard — generalise servers
- [x] Task 3: generic list logic and prefs factory in `components/list/`; servers `list.ts` / `listPrefs.ts` as instances (M)
- [x] Task 4: generic `DenseList` table + cards; `ServerList` as an instance (M)
- [x] Task 5: generic `ColumnChooser` and `StatRow`; servers toolbar and stat row as instances (S)
- [x] Task 6: generic `FilteredList` page body; `/servers` uses it; domain and misc read-only list datasets seeded (M)

### Phase 3: Domains
- [x] Task 7: domains list config (columns, sort keys incl. suffix, search fields, URL schema, prefs key) + stats query (S)
- [x] Task 8: `/domains` dense list + stat row via shared `ServiceList`; list e2e for domains (M)

### Phase 4: Misc
- [x] Task 9: misc list config (provider null last, search fields, URL schema, prefs key) + stats query (S)
- [x] Task 10: `/services` dense list + stat row; list e2e for misc (M)
- [x] Task 11: `SimpleList` deleted; `InactiveBadge` moves to `ServiceList`; detail pages re-pointed (S)
- [x] Task 12: matrix every-column pass for `/domains` and `/services`, light + dark (S)

### Conditional
- [x] Task E: CI e2e 3 jobs × sixths → 4 jobs × eighths, when the slowest job passes ≈ 4.5 min (S)

### Checkpoint B
- [x] Browser QA pass (ego-browser subagent at 1440 / 1024 / 768 / 390 / 320, light + dark) of both lists and stat
      rows (tabs, search, sort, chooser, resize, Reset, reload, cards), plus a servers list smoke check; owner looks

### Checkpoint C
- [x] CI green with every e2e job within 5 min; Success Criteria 8, 9, 10 met and mapped to tests in the spec; spec
      status → "implemented"
- [x] Owner review; merge PR (rebase); release (core 0.8.0, dashboard 0.8.0 expected): PR #17 merged
      2026-12-21; release PR #18 merged as cc57492; tags core-v0.8.0 and dashboard-v0.8.0 on cc57492

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Generalising the servers list changes servers behaviour (stored prefs, URL, Tab order, widths, Reset keeping short hostnames) | High | Tasks 3–6 behaviour-free behind unedited servers vitest + `servers-list.spec.ts` + matrix; servers modules keep exports, key and stored shape; a needed test change stops for a decision |
| CI e2e passes 5 min per job with two more list suites | High | Slowest job recorded per task; Task E at ≈ 4.5 min; no check narrowed |
| Generic TypeScript over column-id tuples forces casts or widens servers types | Med | Factories generic over the `as const` column table; `pnpm typecheck` on every task; servers type exports unchanged |
| Parallel e2e writers move the stat totals under the stat-row checks | Med | Same poll pattern as servers (read API and page until they agree); value checks on mocked stats |
| `/api/{type}/stats` captured by the `{id}` route | Med | Literal route registered; test that `stats` returns stats, not `404` / `422` |
| Long domain names (253 chars) and labels (63) overflow at 320 px or in the table | Med | Seeded long values; cells truncate, cards `wrap-anywhere`; matrix every-column pass |
| Owner misses the Part 1 name tooltip (spec decision 20) | Low | Recorded as a lead default the owner may override; a tooltip would go into all three lists at once |
| Three persisted stores collide or rehydrate each other's data | Low | One key per type; prefs test per key; garbage → defaults per type |

## Open Questions

- None blocking. Lead defaults 16–24 in the spec are the owner's to override.
