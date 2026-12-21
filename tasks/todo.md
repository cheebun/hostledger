# Tasks: services — Part 2

Spec: [SPEC-services](../docs/spec/SPEC-services.md) · Plan: [tasks/plan.md](plan.md)

Definition of done for every task: `make test && make lint` green (clippy `-D warnings`, fmt); for dashboard tasks
also `pnpm --dir dashboard typecheck`, `test`, `build`, `e2e`, with the full e2e time recorded (local, and the slowest
CI job's e2e step once pushed; budget 5 min per CI job; ≈ 4.5 min triggers Task E before the next task). Tests written
first for every behaviour. No `unwrap()`/`expect()` outside tests; integer money only; PG code paths compile; no commit
mixes `crates/` and `dashboard/`; root-level changes (CI workflow) in their own commit; no new dependency; strings in
`src/strings.ts`; existing servers tests unchanged (`servers_*.rs`, `servers/*.test.ts`, `servers.spec.ts`,
`servers-list.spec.ts`, matrix servers routes).

---

## Task 1: shared stats in `common`

**Description:** Move the stats parts every service type needs out of `servers/{repo,handlers}.rs` into
`src/common.rs`: the active-recurring price query for a table (`WHERE active AND term <> 'one_time'`) and the
convert-and-sum loop (monthly / yearly in `DISPLAY_CURRENCY`, `not_converted`, `i128` sums, overflow →
`AppError::Internal`). Servers keeps its counts query (with Keep) and calls the shared code. No behaviour change.

**Acceptance criteria:**
- [x] Every existing servers test passes without edits (`stats_of_an_empty_inventory_are_zero`,
      `stats_count_and_sum_active_recurring_servers`, …)
- [x] Unit tests next to the moved code: sums with a missing rate, `one_time` excluded, empty input → zeros

**Verification:** `make test && make lint`
**Dependencies:** None
**Files:** `src/common.rs`, `src/servers/{repo,handlers}.rs`
**Scope:** S

---

## Task 2: domain and misc stats endpoints

**Description:** `domains::repo::stats` and `misc::repo::stats` (total, active, active recurring prices; two statements
whatever the row count) and `GET /api/domains/stats`, `GET /api/misc/stats` returning `{"total","active",
"monthly_cents","yearly_cents","currency","not_converted"}` (no `keep`). Literal routes next to `/{id}`.

**Acceptance criteria:**
- [x] Empty inventory → zeros for both types
- [x] Mixed rows (active / inactive, `one_time`, a currency without a rate, each term) → counts and sums as computed by
      hand; `not_converted` counts only active recurring rows without a rate
- [x] `stats` is not read as an id (no `404` / `422`); signed out `401`; Bearer allowed
- [x] PG paths compile; curl walk-through for Checkpoint A recorded

**Verification:** `make test && make lint`; curl against `make run`
**Dependencies:** Task 1
**Files:** `src/domains/{repo,handlers}.rs`, `src/misc/{repo,handlers}.rs`, `tests/services_api.rs`
**Scope:** M

---

## Checkpoint A
- [x] All green; curl walk-through (both stats empty, after seeding, with a missing rate, signed out) in the PR
      description

---

## Task 3: generic list logic and prefs factory

**Description:** `dashboard/src/components/list/list.ts`: `MIN_WIDTH` / `MAX_WIDTH`, the column type (id, label,
width, defaultVisible), a comparator built from a sort-key table (nulls last either way, ties by name with the
numeric case-insensitive collator, then id), substring search over a fields getter, `STATUSES` / `inTab` /
`tabCounts`, and the `?status=&q=&sort=&dir=` Zod schema built from the sortable ids. `listPrefs.ts`: a zustand
`persist` store factory (key, columns, always-on column, optional extra fields with defaults that Reset leaves
alone; Zod-checked, garbage → defaults). `servers/list.ts` and `servers/listPrefs.ts` become instances with every
export kept; short hostnames stays servers-only.

**Acceptance criteria:**
- [x] `servers/list.test.ts` and `servers/listPrefs.test.ts` pass unedited
- [x] New `components/list/{list,listPrefs}.test.ts` cover the factories with a small test column table: comparator
      ties and nulls, search, tab counts, schema fallbacks, prefs garbage → defaults, extra field survives Reset

**Verification:** typecheck, vitest, build, e2e (servers-list unchanged)
**Dependencies:** Checkpoint A
**Files:** `dashboard/src/components/list/{list,list.test,listPrefs,listPrefs.test}.ts`, `dashboard/src/servers/{list,listPrefs}.ts`
**Scope:** M

---

## Task 4: generic dense table

**Description:** `components/list/DenseList.tsx`: the resize handle (pointer capture, arrow keys 8 / 32 px,
double-click default), sortable header cells with `aria-sort`, the table at stored widths scaled down to the room but
never below 48 px, frame scroll as a named region (Tab stop only while it scrolls), truncating cells, and the cards
below `md` through a render prop. Columns, cells, prefs store, row link and muted-row rule come in as props.
`ServerList.tsx` keeps `ServerFlags`, `HostnameText` and its cells and renders through it.

**Acceptance criteria:**
- [x] `servers-list.spec.ts` (resize, keyboard, frame scroll, every column at each width, cards) and the matrix pass
      unedited; vitest unchanged
- [x] CSP unchanged: widths still go through React `style` props

**Verification:** typecheck, vitest, build, e2e; slowest CI e2e step recorded
**Dependencies:** Task 3
**Files:** `dashboard/src/components/list/DenseList.tsx`, `dashboard/src/servers/ServerList.tsx`
**Scope:** M (one large file moved, one thinned)

---

## Task 5: generic column chooser and stat row

**Description:** `components/list/ColumnChooser.tsx` (Menu with one checkbox per column, always-on column disabled,
Reset; store and columns as props) and `components/list/StatRow.tsx` (a query, the entries it shows, the grid
classes; nothing while loading, inline alert on failure, the not-converted note). Servers' `ListToolbar.tsx` and
`StatRow.tsx` become instances; `ShortHostnamesSwitch` stays in servers.

**Acceptance criteria:**
- [x] servers chooser, Reset, stat-row values, note, layout (2 / 3 / 5) and failed-stats e2e pass unedited

**Verification:** typecheck, vitest, build, e2e; slowest CI e2e step recorded
**Dependencies:** Task 4
**Files:** `dashboard/src/components/list/{ColumnChooser,StatRow}.tsx`, `dashboard/src/servers/{ListToolbar,StatRow}.tsx`
**Scope:** S

---

## Task 6: generic page body + seeded datasets

**Description:** `components/list/FilteredList.tsx`: `useSearchText` (typing replaces the history entry, Back /
Forward refill the box), tabs with counts, search box, a toolbar slot, the new button, the filtered and sorted rows
from the route's search and navigate, "no matches", and the page's loading / error with Retry / empty states.
`_app.servers.index.tsx` uses it with the servers toolbar. `auth.setup.ts` seeds the read-only domain and misc list
datasets (one tag; covering the cases listed in the plan's "e2e data"), asserted once in setup; `admin.ts` documents
them as tables like `SEEDED_LIST_SERVERS`.

**Acceptance criteria:**
- [x] servers tabs / search / sort / reload / Back / garbage-parameter / Tab-order e2e pass unedited
- [x] Setup asserts both datasets as stored (active, currency, term, converted, provider / registrar, labels)

**Verification:** typecheck, vitest, build, e2e; slowest CI e2e step recorded
**Dependencies:** Task 5
**Files:** `dashboard/src/components/list/FilteredList.tsx`, `dashboard/src/routes/_app.servers.index.tsx`, `dashboard/e2e/{admin,auth.setup}.ts`
**Scope:** M

---

## Task 7: domains list config + stats query

**Description:** `domains/list.ts`: the columns of spec decision 16, sort keys of decision 17 (suffix by suffix then
name; registrar by name), search over name, registrar, nameservers, labels, IPs, the URL schema, and the prefs store
under `hostledger:domains-list` (`{visible, widths}`). `components/service/stats.ts`: the stats Zod schema without
Keep and its four entries. `domains/api.ts`: `domainStatsQuery` keyed under `DOMAINS_KEY`.

**Acceptance criteria:**
- [x] vitest: every sort key incl. suffix ties and nulls last; search over each field and not over notes; tab counts;
      URL fallbacks; prefs key, garbage → defaults, `name` always on; stats schema parse
- [x] `domains/api.test.ts`: the stats query reads `/api/domains/stats` and refuses a fractional count (as servers);
      its key sits under `DOMAINS_KEY`, so the existing write invalidation refetches it

**Verification:** typecheck, vitest
**Dependencies:** Task 6
**Files:** `dashboard/src/domains/{list,list.test,api,api.test}.ts`, `dashboard/src/components/service/stats.ts`, `dashboard/src/strings.ts`
**Scope:** S (six small files)

---

## Task 8: `/domains` dense list and stat row

**Description:** `components/service/ServiceList.tsx`: cells shared by domains and misc (name link, price, due date,
labels, IPs, yearly, discount, owned since), the Inactive / Auto-renew flags (inline in cells, wrapping in cards) and
the card of spec decision 22. `domains/DomainList.tsx`: registrar, suffix and nameservers cells. `/domains` uses
`FilteredList` + the generic stat row (2 per row below `lg`, 4 from `lg`) + chooser. `e2e/service-lists.spec.ts`
written first, parametrised by type, with the domains entry: tabs and counts under a search, search fields, sort asc
/ desc with `aria-sort` (suffix included; Labels, IPs, Nameservers, flags not buttons), reload / Back, garbage
parameters, chooser order / show / hide / reload, drag and keyboard resize + 48 px minimum + reload, Reset, cards
below `md` with 44 px targets, stat-row values (poll pattern), note, layout and failed-stats alert.

**Acceptance criteria:**
- [x] The domains entry of `service-lists.spec.ts` green on both browsers; servers e2e unchanged
- [x] Long names and labels end in an ellipsis in cells and wrap in cards; no `title` on cells (spec decision 20,
      confirmed by the owner 2026-12-21; the three Part 1 list tests in `domains.spec.ts` replaced, see d4a0d57)
- [x] Local and slowest-CI-job e2e time recorded: local 5.8 min (service-lists + domains + servers-list + matrix,
      `--workers=2`, chromium + webkit); slowest CI e2e step 3m29s (shard 2/3, run 50713494490 at d4a0d57)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 7
**Files:** `dashboard/src/components/service/ServiceList.tsx`, `dashboard/src/domains/DomainList.tsx`, `dashboard/src/routes/_app.domains.index.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/service-lists.spec.ts`
**Scope:** M

---

## Task 9: misc list config + stats query

**Description:** `misc/list.ts`: the columns of spec decision 16, sort keys (provider by name, none last), search over
name, provider, labels, IPs, the URL schema, prefs under `hostledger:misc-list`. `misc/api.ts`: `miscStatsQuery`
keyed under the misc list key.

**Acceptance criteria:**
- [x] vitest and `misc/api.test.ts` as Task 7 for misc, incl. a service without a provider sorting last both ways and not matching "None"
      unless its other fields do

**Verification:** typecheck, vitest
**Dependencies:** Task 8
**Files:** `dashboard/src/misc/{list,list.test,api,api.test}.ts`, `dashboard/src/strings.ts`
**Scope:** S

---

## Task 10: `/services` dense list and stat row

**Description:** `misc/MiscList.tsx` (provider cell, "None" without one) on the shared `ServiceList`; `/services` uses
`FilteredList`, the stat row and the chooser. The misc entry joins `service-lists.spec.ts`.

**Acceptance criteria:**
- [x] The misc entry green on both browsers (every check listed in Task 8, plus "None" in cell and card; the three
      Part 1 list tests in `misc.spec.ts` replaced under spec decision 20, owner 2026-12-21, see d937852)
- [x] Local and slowest-CI-job e2e time recorded: local 8.5 min (service-lists + misc + domains + servers-list +
      matrix, `--workers=2`, chromium + webkit); slowest CI e2e step 4m00s (shard 1/3, run 50718019400 at d937852)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 9
**Files:** `dashboard/src/misc/MiscList.tsx`, `dashboard/src/routes/_app.services.index.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/service-lists.spec.ts`
**Scope:** M

---

## Task 11: `SimpleList` deleted

**Description:** Delete `components/service/SimpleList.tsx`; `InactiveBadge` moves into `ServiceList.tsx` (one badge
markup for list and detail); the domain and misc detail pages import it from there. Strings only `SimpleList` used are
removed.

**Acceptance criteria:**
- [x] No import of `SimpleList` left; detail-page e2e (`domains.spec.ts`, `misc.spec.ts`) and matrix pass unedited
      (eea803b; no string was used by `SimpleList` alone, so `strings.ts` is unchanged); slowest CI e2e step 4m28s
      (shard 2/3, run 50720729075)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 10
**Files:** `dashboard/src/components/service/{SimpleList,ServiceList}.tsx`, `dashboard/src/routes/{_app.domains.$id.index,_app.services.$id.index}.tsx`, `dashboard/src/strings.ts`
**Scope:** S

---

## Task 12: matrix every-column pass

**Description:** `matrix.spec.ts`: like the servers pass, `/domains` and `/services` once more with every optional
column on (stored before the app loads), light and dark: no overflow at any width, axe clean at 360 and 1440, the
stored columns took effect.

**Acceptance criteria:**
- [x] Green on both browsers; slowest-CI-job e2e time recorded (< 5 min): 8 new tests (ce60ab5); slowest CI e2e
      step 4m36s (shard 2/3, run 50721660411), past ≈ 4.5 min, so Task E runs next

**Verification:** e2e
**Dependencies:** Task 11
**Files:** `dashboard/e2e/matrix.spec.ts`
**Scope:** S

---

## Task E (conditional): e2e in eighths

**Trigger:** the slowest CI job's e2e step passes ≈ 4.5 min after any dashboard task; runs before the next task.

**Description:** `.github/workflows/ci.yml`: the `dashboard-e2e` matrix from 3 jobs running sixths to 4 jobs running
eighths (1 8 / 2 7 / 3 6 / 4 5) with `--shard=$q/8`; the merge job and the "every shard passed" check cover all four;
typecheck / vitest stay on job 1. Commit `ci(ci): …` on its own.

**Acceptance criteria:**
- [x] CI green; per-job e2e step time recorded before and after (f63a78b, triggered by 4m36s after Task 12):
      before, 3 × sixths (run 50721660411 at ce60ab5) 189 / 276 / 191 s; after, 4 × eighths (run 50722653311 at
      f63a78b) 110 / 228 / 208 / 126 s, slowest 3m48s (shard 2/4)
- [x] Per-eighth test counts equal local `playwright test --list --shard=k/8` (no test lost or doubled): 75 / 75 / 75 /
      78 / 72 / 75 / 74 / 74 for 1/8 … 8/8 in both, each with the 6 setup tests; the eighths' 550 chromium + webkit
      tests are the full list's 550, each once

**Verification:** CI run on the PR
**Dependencies:** the trigger
**Files:** `.github/workflows/ci.yml`
**Scope:** S

---

## Checkpoint B
- [x] ego-browser QA subagent at 1440 / 1024 / 768 / 390 / 320, light + dark: `/domains` and `/services` (stat row,
      tabs, search, sort, chooser, resize, Reset, reload, cards, every column on), plus a servers list smoke check;
      owner looks: QA on 533faad with 20 domains and 15 misc, 5 widths, light + dark, stat sums checked by hand, 0
      blockers / 0 majors; fixed the column-fit overshoot that scrolled the frame when every column fits at 48 px
      (322de23, also on /servers since 0.6.0) and a card due date breaking at the hyphen (cb39a3d); spec wording: the
      card says "Due", as servers

---

## Checkpoint C
- [x] CI green with every e2e job within 5 min; Success Criteria 8, 9, 10 met and mapped to tests in the spec; spec
      status → "implemented": run 50726825968 on cb39a3d green, 4 jobs × eighths, e2e steps 123 / 227 / 155 / 134 s,
      slowest 3m47s (shard 2/4)
- [x] Owner review; merge PR (rebase); release (core 0.8.0, dashboard 0.8.0 expected): PR #17 merged
      2026-12-21; release PR #18 merged as cc57492; tags core-v0.8.0 and dashboard-v0.8.0 on cc57492
