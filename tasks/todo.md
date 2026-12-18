# Tasks: servers — Part 2

Spec: [SPEC-servers](../docs/spec/SPEC-servers.md) · Plan: [tasks/plan.md](plan.md)

Definition of done for every task: `make test && make lint` green (clippy `-D warnings`, fmt); for dashboard tasks
also `pnpm --dir dashboard typecheck`, `test`, `build`, `e2e`, with the full e2e time recorded (local, and CI once
pushed; budget 5 min on CI). Tests written first for every behaviour. No `unwrap()`/`expect()` outside tests; integer
money only; PG code paths compile; no commit mixes `crates/` and `dashboard/`; root-level changes (CI workflow) in
their own commit; no new dependency; strings in `src/strings.ts`; widths only through React `style` props.

---

## Task 1: stats endpoint

**Description:** `GET /api/servers/stats` → `200 {"total","active","keep","monthly_cents","yearly_cents","currency",
"not_converted"}`. `servers::repo::stats`: counts in one SQL query (`keep` = active ∧ keep), plus the active recurring
servers' price / currency / term for the sums; the handler converts them with the stored rates (one load) into the
display currency through the same `pricing` path as `monthly_cents` on a server; servers a missing rate leaves out
count in `not_converted`. Session or Bearer, like the other routes.

**Acceptance criteria:**
- [x] Empty DB → all zeros, `currency` "USD"
- [x] Mixed servers: inactive ones count in `total` only; keep on an inactive server does not count in `keep`; `one_time` is left out of the sums and of `not_converted`; a missing rate → `not_converted` 1 and the rest summed
- [x] Sums equal the per-server `monthly_cents` / `yearly_cents` of the list for the same data
- [x] `/api/servers/stats` is not taken as an id (no `404`); signed out `401`; Bearer allowed
- [x] Fixed number of queries whatever the server count

**Verification:** `make test && make lint`; curl against `make run` (Checkpoint A)
**Dependencies:** None
**Files:** `crates/hostledger-core/src/servers/{repo,handlers}.rs`, `crates/hostledger-core/tests/servers_stats.rs`
**Scope:** M

---

## Checkpoint A
- [x] All green; curl walk-through for stats recorded in the PR description

---

## Task 2: e2e budget

**Description:** Bring CI e2e under 5 min before Part 2 adds tests, dropping no check. CI: the dashboard e2e step
runs as two shards (`--shard=1/2`, `2/2`) with the blob reporter, and a merge step publishes one HTML report on
failure (`ci(ci):` commit, root path). Dashboard: `auth.setup.ts` seeds a small list dataset once (a run tag in each
hostname; active / inactive, keep on / off, promo / flash, several providers, `one_time` and a missing-rate currency,
long values) and writes its ids next to `SEEDED_SERVER`; list tests treat it as read-only.

**Acceptance criteria:**
- [x] Both shards green; together they run every test exactly once (`--list`: 291 unsharded, 147 for `--shard=1/2`
  and 147 for `2/2`; the 3 setup tests run in each shard, which starts its own core, so the 288 others match the
  unsharded list one to one: 144 chromium in 1/2, 144 webkit in 2/2)
- [x] One merged report artifact on failure (`dashboard` job after `dashboard-e2e`; `merge-reports` runs only when a
  shard failed, then the job fails)
- [x] CI dashboard job wall time recorded before and after; e2e part ≤ 5 min — run 50239509743 (bee4813): e2e step
  shard 1 1.4 min, shard 2 3.7 min; slowest shard job 5m39s. Before (unsharded): 6m46s with e2e 4.6 min (run
  50233967439, c2ffb70) and 7m38s with e2e 5.6 min (run 50237088443, 3491876). Shards split by browser, so the
  webkit shard (2/2) is the long pole
- [x] Seeded dataset documented in `admin.ts` (names, which flags) and asserted once in setup (foxtrot's 63-character
  label was documented but not seeded; fixed in b8e1b6d)

**Verification:** `pnpm --dir dashboard e2e` locally (time recorded); CI run on the PR
**Dependencies:** Checkpoint A
**Files:** `.github/workflows/ci.yml`, `dashboard/playwright.config.ts`, `dashboard/e2e/{auth.setup.ts,admin.ts}`
**Scope:** S

---

## Task 3: list logic + preferences store

**Description:** `src/servers/list.ts`: the column table in its fixed order (id, label, default on: Hostname,
Provider, Location, Price, Next due, Labels, flags; optional: Plan, OS, Virtualization, CPU, RAM, Disk, Bandwidth,
Port, Network, IPs, Yearly, Discount, Initial price, Owned since, Transferrable; sortable only for scalar columns — not Labels, IPs, flags; sort key);
`shortHostname` (up to the first dot; IP literals and dotless names unchanged); `matches(server, q)`
(case-insensitive substring over hostname, plan, provider, location, OS, labels, IPs); `compare(column, dir)` (asc /
desc, nulls last; price by `monthly_cents` with `one_time` and not converted last; ties by hostname then id); `tabCounts(servers, q)`; the
`ListSearch` Zod schema (`status` all / active / inactive default active, `q`, `sort` column id, `dir`; each field
`.catch()`es to its default). `src/servers/listPrefs.ts`: zustand `persist` under `hostledger:servers-list`
(visible columns, widths, short hostnames off), Zod-checked, guarded storage as in `stores/preferences.ts`.

**Acceptance criteria:**
- [x] vitest: `shortHostname` for FQDN, bare name, IPv4, IPv6, trailing dot
- [x] vitest: search over each field incl. a label and an IPv6 address, case-insensitive, empty query matches all
- [x] vitest: sort for text, numbers, dates; nulls last both directions; price order with `one_time` and not converted last; stable ties; Labels, IPs and flags are not sortable
  (Transferrable is not sortable either, per the plan's list of scalar columns; unlimited bandwidth sorts as the
  most, not as empty; initial price sorts by currency, then amount)
- [x] vitest: tab counts for a search (each tab counts the rows it would show)
- [x] vitest: `ListSearch` with garbage (`status=x`, unknown `sort`, `dir=up`) → defaults
- [x] vitest: preferences load — garbage → defaults; unknown column dropped; width < 48 → 48; missing field → its default
  (also: widths clamped to ≤ 960 px, Hostname always visible, Reset restores columns and widths)

Done in ab9c670: vitest 293 (52 new); typecheck, build green; full e2e 291 passed locally in 6.8 min (2 workers,
loaded machine). The theme store's guarded storage became the shared `guardedStorage()` in `stores/preferences.ts`.

**Verification:** typecheck, vitest
**Dependencies:** Task 2
**Files:** `dashboard/src/servers/{list,list.test,listPrefs,listPrefs.test}.ts`, `dashboard/src/strings.ts`
**Scope:** M

---

## Task 4: table with drag-resize

**Description:** `ServerList.tsx` renders the table (≥ `md`) from the column table and the preferences store:
`table-layout: fixed`, `<colgroup>` widths through React `style`, cells truncate with an ellipsis. Each header edge
has a resize handle: `role="separator"`, `aria-orientation="vertical"`, `aria-valuenow/min/max`, named after its
column; pointer drag with pointer capture, arrow keys ± 8 px (Shift ± 32), double-click resets to the default width;
min 48 px; rendered widths scaled to the container width (ResizeObserver) so the table never overflows; the store is
written when a drag or key press ends. Cards below `md` unchanged. First tests in the new `e2e/servers-list.spec.ts`.

**Acceptance criteria:**
- [x] e2e: a pointer drag widens a column; arrow keys change it by 8 / 32 px; double-click resets; min 48 px holds; each survives a reload
- [x] e2e: at 768 / 1024 / 1440 px the table never exceeds its container after widening every column; zero CSP violations
  (every column on, each at 960 px; long hostnames end in an ellipsis; axe clean at 1440)
- [x] e2e (chromium + webkit): the handle is reachable by Tab and announced as a separator with its value
- [x] Cards below `md` look as in Part 1 (matrix green)

Done in 3ce0f17: vitest 293; typecheck, build green; full e2e 305 passed locally in 7.0 min (2 workers, loaded
machine; 14 new in `servers-list.spec.ts`). The handles sit in a layer over the header row, before the table in tab
order, not inside the `<th>`: there their name would join the column header's name. Handles are 24 px wide (44 px
tall) so they do not cover the neighbouring headers. Double-click stores the default width through `setWidth`.


**Verification:** typecheck, vitest, build, e2e (time recorded)
**Dependencies:** Task 3
**Files:** `dashboard/src/servers/ServerList.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/servers-list.spec.ts`
**Scope:** M

---

## Task 5: tabs, search, sort in the URL

**Description:** Copy in coss ui Tabs (`shadcn` CLI via `pnpm dlx`; refuse any added package; check for inline
`<style>`). `_app.servers.index.tsx`: `validateSearch` with `ListSearch`; status tabs All · Active · Inactive with
counts that follow the search (default Active); search box (`type="search"`, labelled); scalar-column headers as buttons inside `<th>` with
`aria-sort`, click asc → desc. Tab and sort push history; typing replaces it. Filtering and sorting apply to table and
cards. Part 1 tests that expect inactive rows on `/servers` open `?status=all`.

**Acceptance criteria:**
- [x] e2e on the seeded dataset: each tab shows its rows and count; counts follow the search; search narrows table and cards; a scalar header click sorts asc then desc with `aria-sort`; Labels, IPs and flags headers are not buttons
- [x] e2e: tab, search and sort survive a reload; Back returns to the previous tab / sort; garbage params show the defaults
- [x] Zero CSP violations with Tabs; keyboard: arrows move between tabs

Done in d33f129 (after the column fix 98f3c92, spec 4fe74b2): vitest 293; typecheck, build green; full e2e 321 passed
locally in 8.3 min (2 workers, loaded machine; 16 new in `servers-list.spec.ts`). Tabs came with coss's
`segmented-control.tsx` (its registry dependency; no package, no inline `<style>`); the unselected tabs use the full
`text-muted-foreground` because coss's 72 % tint fails contrast. No tab panels: the tabs filter the one list below.
The search box keeps its text locally and follows `q` on any navigation but its own typing. The router now writes
plain query strings (`parseSearchWith` / `stringifySearchWith`), so `?q=1` stays `?q=1` instead of `?q=%221%22` (the
auth redirect test caught it); `ListSearch.q` also reads `?q=true` as text. Column fix (lead decision 2026-12-18):
columns never render below 48 px; when they don't fit, the table scrolls in its frame, a named region that is a Tab
stop only while it scrolls. Part 1 tests with inactive servers open `?status=all`.

**Verification:** typecheck, vitest, build, e2e (time recorded)
**Dependencies:** Task 4
**Files:** `dashboard/src/components/ui/tabs.tsx`, `dashboard/src/routes/_app.servers.index.tsx`, `dashboard/src/servers/ServerList.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/servers-list.spec.ts`
**Scope:** M (the copied file is review, not authoring)

---

## Task 6: column chooser + short hostnames

**Description:** Toolbar above the table: a "Columns" Menu with one checkbox item per column in the fixed order
(Hostname always on and disabled) and "Reset" (default columns and widths); a "Short hostnames" switch, off by
default. Both write the preferences store. Short hostnames apply to table and cards; the full hostname stays the
link's accessible name and the detail page heading.

**Acceptance criteria:**
- [x] e2e: turning optional columns on and off shows / hides them in fixed order; Reset restores defaults and widths; survives a reload
- [x] e2e: short hostnames off by default; on shortens FQDNs and leaves IP literals; survives a reload
  (table and cards; IP literals seeded by the test with their own catalog entries, outside the shared dataset)
- [x] Menu and switch: 44 px targets at 360 px, keyboard-operable, axe clean (also with the menu open)

Done in 485b3f0: vitest 293; typecheck, build green; full e2e 331 passed locally in 7.0 min (2 workers, loaded
machine; 10 new in `servers-list.spec.ts`). The toolbar runs tabs, search, Columns, Short hostnames, New server ("New
server" moved from the heading row to the end of the toolbar; on its own row while there is no list). Short hostnames
render the short name `aria-hidden` plus the full one `sr-only`, so the link's accessible name stays the full hostname
in the table and the cards. The Tab walks to the resize handle and the table frame now start from "New server".
Before it (4ec0438, `ci(ci):`): e2e shards rebalanced. `fullyParallel` does not change the split in Playwright 1.65
(shards are cut over the test groups in project order, so 1/2 was all chromium and 2/2 all webkit); each CI job now
runs two quarters, 1/4 + 4/4 and 2/4 + 3/4, half of each browser (`--list`: 85 / 85 / 85 / 85 with 3 setup each,
331 unsharded).

**Verification:** typecheck, vitest, build, e2e (time recorded)
**Dependencies:** Task 5
**Files:** `dashboard/src/servers/{ServerList,ListToolbar}.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/servers-list.spec.ts`
**Scope:** S

---

## Task 7: stat row + matrix

**Description:** `serverStatsQuery` with a Zod `ServerStats` schema; `StatRow.tsx` above the list: Total · Active ·
Keep · Monthly · Yearly (money through `formatMoney`), two per row on phones, three ≥ `md`, five ≥ `lg`;
"n not converted" under Monthly and Yearly when > 0. Create, update and delete invalidate it (`onServersChanged`).
The matrix opens `/servers` once more with every optional column on (preferences seeded in `localStorage`) and
Short hostnames on, at every width and mode.

**Acceptance criteria:**
- [x] e2e: the row equals `GET /api/servers/stats` (polled together); a mocked response with `not_converted` > 0 shows the note under Monthly and Yearly
- [x] e2e: creating a server raises Total and Active without a reload
- [x] Layout 2 / 3 / 5 per row at 390 / 768 / 1440; matrix green incl. the all-columns list; full e2e within budget on CI

Done in 0d0b6b1: vitest 294; typecheck, build green; full e2e 343 passed locally in 6.7 min (2 workers, loaded
machine); CI e2e steps 214 s (quarters 1/4 + 4/4: 57 s + 2.6 min) and 167 s (2/4 + 3/4: 1.3 + 1.4 min), no retries.
The row is a `section` named "Server totals" holding a `dl`; nothing shows until the stats load. The live-values test
reloads until a page / API pair agrees (other tests write servers in parallel); the shared dataset's delta keeps the
note on. The create test answers stats with a stand-in that counts its own `POST`, so parallel writes can't move the
numbers; it checks a window marker for "no reload". Layout also checked at 320 (2 per row) and the row sits above
the tabs. The spec already said five ≥ `lg`; no spec change.
Before it (8184bda, `test(dashboard):`): the WebKit flake in "at 320 px the form with long values". CI's failure
listed `/api/servers?limit=1000`, `/api/catalogs` and `/api/version` cut off: the list page's own requests. The test
opened `/servers` with a bare `goto`, seeded through the API and navigated away without waiting. It now uses
`openList` (network idle), as does "edit shows the stored values"; `openNew` waits for network idle too, since tests
reload right after it. A probe (`goto /servers` then straight to another page) failed 5/10 on WebKit, 0/10 with the
wait; the test itself passed 20/20 before and after locally (the race needs CI's timing).

**Verification:** typecheck, vitest, build, e2e (time recorded)
**Dependencies:** Task 6
**Files:** `dashboard/src/servers/{api.ts,schemas.ts,StatRow.tsx}`, `dashboard/src/routes/_app.servers.index.tsx`, `dashboard/e2e/{servers-list,matrix}.spec.ts`
**Scope:** S

---

## Checkpoint B
- [x] ego-browser QA subagent at 1440 / 390 / 320, light + dark: tabs, search, sort, chooser, resize (pointer and keyboard), short hostnames, stat row, cards below `md`; owner looks
  - QA 2026-12-18 (ego-browser, 1440/1024/768/390/320, light+dark): stat row matched API (25/20/8, $76.13/$913.59, 2 not converted); 1 bug + 2 minor fixed in 4a689eb
  - Passed 2026-12-18, owner delegated

---

## Checkpoint C
- [x] CI green within the e2e budget; Success Criteria 8, 9, 10 met; spec status → "Part 2 implemented"
  - CI run 50276076233 (70dc2f9): e2e steps 2m57s (quarters 1/4 + 4/4) and 3m41s (2/4 + 3/4)
- [ ] Owner review; merge PR (rebase); release (core 0.6.0, dashboard 0.6.0 expected)
