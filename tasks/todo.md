# Tasks: catalogs + pricing

Specs: [SPEC-catalogs](../docs/spec/SPEC-catalogs.md) · [SPEC-pricing](../docs/spec/SPEC-pricing.md) ·
Plan: [tasks/plan.md](plan.md)

Definition of done for every task: `make test && make lint` green (clippy `-D warnings`, fmt); for dashboard tasks
also `pnpm --dir dashboard typecheck`, `test`, `build`, `e2e`. Tests written first for every behaviour. No
`unwrap()`/`expect()` outside tests; no floats for money; no real network in any test; both migration dirs in
lockstep; no commit mixes `crates/` and `dashboard/`.

---

## Task 1: catalogs core

**Description:** Migration `0003_catalogs` (providers, locations, os, labels: `id`, `name`, `name_key` UNIQUE,
`created_at`). `src/catalogs/`: kind parsing, name validation (trim, 1–64 chars, no control chars), repository,
`usage` registry (static list, empty), handlers for `GET /api/catalogs`, `GET/POST /api/catalogs/{kind}`,
`PATCH/DELETE /api/catalogs/{kind}/{id}`. Delete guard counts usage and deletes in one transaction.

**Acceptance criteria:**
- [x] Find-or-create is case-insensitive: `201` new, `200` existing; rename onto another entry's name → `422 fields.name`
- [x] Delete of an entry referenced by a test table registered in `usage` → `409 {"error":"in use","used":n}`; otherwise `204`
- [x] Unknown kind / id → `404`; signed out `401`; Bearer allowed; cookie write without CSRF `403`

**Verification:** `make test && make lint`; PG variants compile.
**Dependencies:** None
**Files:** `migrations/{sqlite,postgres}/0003_catalogs.sql`, `src/catalogs/{mod,repo,handlers,usage}.rs`, `src/lib.rs`, `src/http/mod.rs`, `tests/catalogs.rs`
**Scope:** M

---

## Task 2: pricing library

**Description:** Add `time` (0.3). `src/pricing/`: `Term` (7 values), `Price` / `OriginalPrice` / initial price with
validation (all-or-none for original, `fields.*` names), the shared SQL column fragment + binds, `annualize`,
`convert` (via USD, `i128`, half-up once), `discount` (ratio + yearly savings, incl. price above original),
`initial_change`, `add_months_clamped`, `due::sweep(db, table, today)` with a static registry (empty) — roll
auto-renew items by whole terms to the first date ≥ today, deactivate non-renewing past-due items, never touch
`one_time` or empty dates.

**Acceptance criteria:**
- [x] Table tests: every term, rounding edges, JPY, missing rate → `None`, mixed one-time vs recurring → no ratio
- [x] Month clamping: Jan 31 → Feb 28/29 → Mar 31 on the billing day (`due_day`), also across separate sweeps;
  Dec → Jan; leap and non-leap years
- [x] Discount: both `one_time` compares the one-off amounts (one-time savings); mixed terms → none
- [x] Sweep on a test table: multi-term roll, deactivation, one-time untouched, second run changes nothing

**Verification:** `make test && make lint`
**Dependencies:** Task 1 (shared files only)
**Files:** `Cargo.toml`, `Cargo.lock`, `src/pricing/{mod,term,money,convert,discount,dates,due}.rs`, `src/lib.rs`, `tests/pricing_due.rs`
**Scope:** M

---

## Task 3: exchange rates

**Description:** Add `reqwest` (0.13, rustls with the `ring` provider, JSON; no native-tls, no aws-lc). Migration
`0004_rates` (`exchange_rates`, `exchange_rates_meta`). `HOSTLEDGER_RATES_URL` in `config.rs` (default Frankfurter;
empty → never fetch). Fetcher: strict parse, 10 s timeout, 3 tries with backoff, one fetch at a time, keep last good
rates and record `last_error`; at startup when older than 24 h, then every 24 h. Due sweep at startup and daily at
00:10 UTC. `GET /api/currencies`, `GET /api/rates`, `POST /api/rates/refresh` (session + CSRF, once a minute).

**Acceptance criteria:**
- [x] Mock server: success stores rates and survives a restart; bad JSON / 500 / timeout keep old rates and record the error
- [x] Refresh: `202`, then `429` + `Retry-After` within a minute; Bearer can read rates
- [x] `cargo tree -i aws-lc-sys` empty; all 6 core-image CI jobs green (run 49486789372)

**Verification:** `make test && make lint`; CI image jobs
**Dependencies:** Task 2
**Files:** `Cargo.toml`, `Cargo.lock`, `migrations/{sqlite,postgres}/0004_rates.sql`, `src/config.rs`, `src/pricing/{rates,scheduler}.rs`, `src/pricing/handlers.rs`, `src/main.rs`, `src/http/mod.rs`, `tests/rates.rs`
**Scope:** M

---

## Checkpoint A
- [x] All green; curl walk-through recorded in the PR description

---

## Task 4: Catalogs navigation and pages

**Description:** `src/nav.ts` gains groups (main five + "Catalogs" with four entries); Sidebar and MobileNav render
groups with counts from `GET /api/catalogs`; drawer scrolls. `/catalogs/$kind` route: add field (Enter adds),
list with inline rename, delete with coss ui Alert Dialog, in-use count and disabled delete with a text reason.
Schemas next to the page; strings in `src/strings.ts`.

**Acceptance criteria:**
- [x] The four pages join the matrix automatically (widths × modes × browsers, axe, touch targets) and pass
- [x] e2e: add, rename, rename collision message, delete; counts update in the sidebar
- [x] 320 px drawer: no overflow, scrolls, Sign out reachable; full e2e < 5 min (165 tests, 2.2 min locally)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Checkpoint A
**Files:** `dashboard/src/nav.ts`, `dashboard/src/components/layout/{Sidebar,MobileNav,NavList}.tsx`, `dashboard/src/routes/_app.catalogs.$kind.tsx`, `dashboard/src/catalogs/{api,schemas}.ts`, `dashboard/src/components/ui/alert-dialog.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/catalogs.spec.ts`
**Scope:** L (one feature, many small files)

---

## Task 5: CatalogPicker — moved to `servers` (owner decision 2026-12-15)

- [x] Moved to `servers` (owner decision 2026-12-15): built and tested there with the server create/edit form; no
  test-only page. Original scope kept below for reference.

**Description:** `src/components/catalog/CatalogPicker.tsx` on the coss ui Combobox (Base UI): single-select
(provider, location, OS) and multi-select (labels), case-insensitive filter, `Create "<typed>"` option only when
nothing matches, selects the created entry; keyboard-operable, 44 px targets, full-height sheet on phones. A page for
e2e that is not part of the production build.

**Acceptance criteria:**
- vitest: filtering and when the create option appears (→ servers)
- e2e: create-in-place selects the new entry; multi-select adds and removes labels; keyboard only works (→ servers)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 4
**Files:** `dashboard/src/components/catalog/CatalogPicker.tsx(+test)`, `dashboard/src/components/ui/combobox.tsx`, test page + its build gate, `dashboard/e2e/picker.spec.ts`
**Scope:** M

---

## Task 6: Settings exchange-rates card + nav highlights sub-pages

**Description:** Settings page: "Exchange rates" card (source date, last fetch in UTC, number of currencies, the
seven common rates per 1 USD, last error, Refresh with polling; 429 and 409 messages). The pricing form components
moved to `servers` (owner decision 2026-12-15). Navigation: an entry is active on its own path and its sub-pages;
`/` only on `/` exactly.

**Acceptance criteria:**
- [x] e2e (real core, fetching disabled): never-fetched / disabled state; Refresh → disabled message
- [x] e2e (`page.route` mocks): error warning; Refresh 202 then polled data shows the new date; 429 → retry message
- [x] Nav: sub-pages highlight their entry, `/` only exact; matrix stays green (179 e2e tests, 2.4 min locally)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 4
**Files:** `dashboard/src/routes/_app.settings.tsx`, `dashboard/src/rates/*`, `dashboard/src/nav{,.test}.ts`, `dashboard/src/components/layout/NavList.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/{rates,frame}.spec.ts`
**Scope:** M

---

## Checkpoint B
- [x] ego-browser QA subagent at desktop and phone width; owner looks
  - QA passed 2026-12-15 (ego-browser, 1440/390/320, light+dark); 3 minor findings fixed; `enabled` added to `GET /api/rates`
- [x] Owner browser check 2026-12-17: scheduler wall-clock fix, empty status lines, rename message (owner passed 2026-12-17)

---

## Checkpoint C
- [x] CI green; Success Criteria of both specs met; spec statuses → implemented
- [ ] Owner review; merge PR; release (core 0.4.0, dashboard 0.4.0 expected)
