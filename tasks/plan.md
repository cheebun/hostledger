# Implementation Plan: servers — Part 2

Source spec: [docs/spec/SPEC-servers.md](../docs/spec/SPEC-servers.md) (approved 2026-12-17) · Plan: owner approved 2026-12-18
Previous plans (foundation, deploy, frontend-shell, auth, catalogs + pricing, servers Part 1 — complete; servers
Part 1 merged as PR #11 (937cea8) and released as 0.5.0 (2c89de9), which closes its last Checkpoint C box): see git
history of this file.

## Overview

Part 2 of `servers` (→ core 0.6.0, dashboard 0.6.0): `GET /api/servers/stats` in the core; in the dashboard the dense
list — status tabs with counts, search, sort by column header, column chooser, drag-resize, short-hostnames toggle
(off by default) — with tab / search / sort in the URL and list choices persisted per browser, and the stat row
Total · Active · Keep · Monthly · Yearly. Success Criteria 8, 9 and 10.

## Architecture Decisions

- **One branch `servers-part2`, one draft PR**, rebase-merged. Tasks run **sequentially**: they share
  `strings.ts`, `ServerList.tsx`, the list route and `e2e/servers-list.spec.ts` (AGENTS.md "Parallel Work").
- **Core first, then dashboard.** Task 1 is core-only; Tasks 2–7 are dashboard-only; no task and no commit mixes
  `crates/` and `dashboard/` (AGENTS.md "Releases"). The CI workflow change in Task 2 is a root-level path, so it is its
  own `ci(ci):` commit, never folded into a `dashboard` commit. Ticks in `tasks/` go in separate `docs(tasks):`
  commits after each dashboard task (core task: ticks may ride in a `docs(tasks):` commit too).
- **Stats are one endpoint, computed in Rust**: counts in SQL (`total`, `active`, `keep` = active ∧ keep); monthly /
  yearly sums over active recurring servers through the same `pricing` conversion the list uses, with one rates
  load; `not_converted` counts the active recurring servers a missing rate leaves out. `/api/servers/stats` is a
  static route, so it wins over `/api/servers/{id}`; a test pins that.
- **The list is computed in the browser** from the one `limit=1000` request (spec: no server-side search or sort).
  Pure functions in `src/servers/list.ts` — column table, `shortHostname`, search match, sort comparator, URL search
  schema — tested with vitest; components only wire them.
- **URL state through TanStack Router `validateSearch`** with a Zod schema whose fields `.catch()` to defaults
  (`status=active`, empty `q`, no sort); defaults are left out of the URL. Tab and sort changes push a history entry,
  search typing replaces it, so Back steps through tabs and sorts, not keystrokes.
- **List preferences**: `src/servers/listPrefs.ts`, a zustand `persist` store under `hostledger:servers-list` with
  the same guarded storage as `stores/preferences.ts`; Zod-checked on load (unknown columns dropped, widths clamped to
  ≥ 48 px, garbage → defaults). Holds visible columns, widths and the short-hostnames flag.
- **Drag-resize under the strict CSP**: `table-layout: fixed` with a `<colgroup>`; widths only through React `style`
  props (CSSOM). The handle is a focusable `role="separator"` (`aria-orientation="vertical"`, `aria-valuenow/min/max`,
  labelled by its column): pointer capture while dragging, arrow keys ± 8 px (Shift ± 32), double-click resets; the
  store is written on pointer-up / key, not on every move. Rendered widths are
  the stored ones scaled down to the container (ResizeObserver), never below 48 px; when they still don't fit, the
  table scrolls inside its own frame, never the page (lead decision 2026-12-18); cells truncate.
- **Owner decisions 2026-12-18** (spec Decisions 14–17):
  - Sortable headers: scalar columns only (hostname, provider, location, OS, plan, virtualization, CPU, RAM, disk
    total, bandwidth, port, network, price, yearly, discount, initial price, next due, owned since); Labels, IPs and
    flags do not sort.
  - Tab counts follow the search (each tab counts the rows it would show for the current search).
  - Column chooser Reset restores the default columns and widths; short hostnames untouched.
  - e2e budget: two parallel CI shards, doubled setup minutes accepted; no check narrowed (Task 2).
- **Risky UI first**: drag-resize and the persisted store (Task 3), then URL state (Task 4), before the chooser,
  toggle and stat row build on them.
- **No new dependencies.** Tabs is copied in from coss ui with the `shadcn` CLI (needs only `@base-ui/react`, already
  installed) and checked for inline `<style>`; Menu, Switch, zustand, Zod and ResizeObserver are already there.
- **e2e budget (5 min on CI; today 3.9 min locally, 5.7 min on CI — already over)**: Task 2 brings CI back under
  budget before Part 2 adds tests, without dropping a check: (1) Playwright sharding across two CI jobs with blob
  reports merged into one HTML report; (2) Part 2 list tests read one shared, read-only dataset that `auth.setup.ts`
  seeds once under a run tag (tests narrow to it with `?q=<tag>`), instead of seeding per test; (3) every later
  dashboard task records local and CI e2e time in its ticks, and stops for a decision if CI passes 5 min.

## Task List

### Phase 1: Core
- [x] Task 1: `GET /api/servers/stats` — counts, keep = active ∧ keep, monthly / yearly sums, not_converted (M)

### Checkpoint A
- [x] `make test && make lint` green; curl `GET /api/servers/stats` (empty DB, then mixed servers incl. inactive, keep off, `one_time`, a missing rate) recorded in the PR

### Phase 2: Dashboard
- [x] Task 2: e2e budget — CI sharding (2 jobs, merged report) + shared seeded list dataset in setup; times recorded (S)
  — CI e2e 1.4 / 3.7 min per shard (was 4.6–5.6 min unsharded), slowest dashboard job 5m39s (was 6m46s–7m38s)
- [x] Task 3: pure list logic (`list.ts`: columns, short hostname, search, sort, URL schema) + list preferences store (M)
- [x] Task 4: table on the column model with drag-resize (pointer + keyboard, double-click reset, clamp) persisted (M)
- [x] Task 5: URL state — status tabs with counts (Tabs copied in), search box, sortable headers (M)
- [x] Task 6: toolbar — column chooser (Menu checkboxes, fixed order, Reset) + short-hostnames toggle (S)
- [x] Task 7: stat row from `/api/servers/stats` (2 / 3 / 5 per row, "n not converted") + matrix for the dense list (S)

### Checkpoint B
- [x] Browser QA pass (ego-browser subagent at 1440 / 390 / 320, light + dark) of the list: tabs, search, sort, chooser, resize (pointer and keyboard), short hostnames, stat row, cards below `md`; owner looks
  — passed 2026-12-18, owner delegated (QA at 1440 / 1024 / 768 / 390 / 320, light + dark; 1 bug + 2 minor fixed in 4a689eb)

### Checkpoint C
- [x] CI green within the 5 min e2e budget; Success Criteria 8, 9, 10 met; spec status → "Part 2 implemented"
  — CI run 50276076233 (70dc2f9): e2e steps 2m57s (quarters 1/4 + 4/4) and 3m41s (2/4 + 3/4)
- [ ] Owner review; merge PR (rebase); release (core 0.6.0, dashboard 0.6.0 expected)

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Drag-resize breaks the strict CSP or keyboard access (inline style attributes, pointer-only handle) | High | Task 4 early; React `style` props only; `securitypolicyviolation` fails every e2e load; separator role with arrow keys, tested by keyboard in both browsers |
| Widths overflow the container at 768–1024 px, or the handle steals clicks from the sort header | High | Rendered widths scaled to the container (ResizeObserver); matrix checks no overflow at every width; handle sits outside the header button; e2e clicks both |
| URL state: back / reload lose tab, search or sort; garbage params crash the route | Med | `validateSearch` with `.catch()` defaults; vitest on the schema; e2e reload and Back for each |
| Persisted preferences corrupt or from an older shape | Med | Zod on load, per-field fallbacks, unknown columns dropped; vitest with garbage values |
| Default tab Active hides inactive rows that Part 1 e2e expects on `/servers` | Med | Task 5 updates those tests to open `?status=all` or the Inactive tab |
| Stat values in e2e race with parallel tests writing servers | Med | e2e compares the row against `GET /api/servers/stats` read in the same poll, plus one mocked response for exact formatting; Keep = active ∧ keep is proven in Rust |
| e2e over the 5 min CI budget (already 5.7 min) | High | Task 2 before any new test; options and costs below |
| The two shards split by browser (1/2 chromium, 2/2 webkit), so webkit is the long pole (3.7 vs 1.4 min after Task 2); each new e2e test costs its webkit time against the budget | Med | Later tasks record the webkit shard's e2e step time; past ≈ 4.5 min, rebalance before reaching for the reserve options. Done before Task 6 (webkit shard 4m02s): `fullyParallel` does not change the split (shards are cut in project order), so each job runs two quarters, 1/4 + 4/4 and 2/4 + 3/4 |

**e2e budget options** (none drops a check):

| Option | Saves | Cost |
|---|---|---|
| Sharding `--shard=1/2` over two CI jobs, blob reports + `merge-reports` | CI wall time ≈ setup + suite / 2 (≈ 5.7 → ≈ 3.5–4 min) | Second runner pays setup again (install, SPA build, cargo build, browsers ≈ 2–3 min of runner time); a merge job; more workflow YAML |
| Shared read-only seeded dataset for list tests (setup seeds once, tests filter by run tag) | ≈ 1–2 s per list test (API seeding + reload) | Tests depend on setup data; rule: list tests never write servers |
| One page load per route for both colour schemes in the matrix (switch `emulateMedia` in place) | One navigation + auth per route × browser (≈ 14 routes × 2 browsers) | Larger tests; a failure names the route, not the mode, until the step title is read |
| Overflow at six widths in light only, dark checked at the axe widths — colour scheme changes colours, not layout | ≈ 40 % of the widths × modes time | Would miss a dark-only layout change (none today); needs owner agreement as it narrows a check |
| `workers: 4` on CI (ubuntu-latest has 4 vCPU; default is 2) | ≈ 30 % | WebKit timeouts under CPU contention (seen locally at high load); retries mask real flakes |

Chosen (owner, 2026-12-18): sharding + shared dataset in Task 2. In reserve: one page load per route and `workers: 4`;
the light-only overflow option is out (it narrows a check).

## Open Questions

- None blocking.
