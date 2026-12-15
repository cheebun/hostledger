# Implementation Plan: catalogs + pricing

Source specs: [docs/spec/SPEC-catalogs.md](../docs/spec/SPEC-catalogs.md),
[docs/spec/SPEC-pricing.md](../docs/spec/SPEC-pricing.md)
Previous plans (foundation, deploy, frontend-shell, auth — complete; auth merged as PR #7, released as 0.3.0): see git
history of this file.

## Overview

Two modules in one branch. `catalogs`: four name lists (providers, locations, OS, labels) with API, a "Catalogs"
sidebar group, one page per catalog and a picker that creates a missing entry in place. `pricing`: the shared price
fields and integer money library (annualize, convert, discount, initial price), exchange rates fetched daily and stored
in the database, the due-date sweep (auto-renew on → roll forward, off → inactive), and the form components later
modules reuse.

## Architecture Decisions

- **One branch `catalogs-pricing`, one draft PR**, rebase-merged. The capability map allows the two modules in
  parallel, but they share `Cargo.toml`, `src/http/mod.rs`, the migration sequence, `nav.ts` and `strings.ts`, so the
  tasks run **sequentially** (AGENTS.md "Parallel Work").
- **Migrations**: `0003_catalogs`, `0004_rates`, in both dirs.
- **Core first, then dashboard.** Tasks 1–3 are core-only, 4–6 dashboard-only; no commit mixes `crates/` and
  `dashboard/` (AGENTS.md "Releases"). One commit per task, ticks inside it. Expected release: core 0.4.0,
  dashboard 0.4.0.
- **Registries instead of tables that don't exist yet**: `catalogs::usage` (who references an entry) and
  `pricing::due` (which tables the sweep visits) are static lists, empty in this branch; `servers` / `services`
  register themselves. Both are tested with a test-only table.
- **No real network in tests**: the rate fetcher always runs against a local mock server (`HOSTLEDGER_RATES_URL`);
  the e2e core gets an empty or mock URL.
- **Integer money only**: cents in BIGINT, rates as fixed-point `per_usd_e10`, `i128` intermediates, one half-up
  rounding at the end.

## Task List

### Phase 1: Core
- [ ] Task 1: catalogs core — migration `0003_catalogs`, repository, `/api/catalogs*`, find-or-create, rename, usage registry + delete guard
- [ ] Task 2: pricing library — `Price` / `OriginalPrice` validation + SQL fragment, annualize, convert, discount, initial price, month arithmetic, due sweep with registry
- [ ] Task 3: exchange rates — migration `0004_rates`, `reqwest` fetcher (startup + daily, retries, keep last good), `/api/currencies`, `/api/rates`, `/api/rates/refresh`, sweep scheduler

### Checkpoint A
- [ ] `make test && make lint` green; curl walk-through (catalog CRUD, find-or-create, 409 guard, rates, refresh 429) in the PR

### Phase 2: Dashboard
- [ ] Task 4: nav groups + "Catalogs" sidebar/drawer with counts; `/catalogs/$kind` page (add, rename, delete with confirm, in-use reason)
- [ ] Task 5: `CatalogPicker` (single + multi, `Create "…"`), vitest + e2e on a page that is not in the production build
- [ ] Task 6: pricing form components (`PriceField`, `AutoRenewSwitch`, `OriginalPriceField`, `formatMoney`, `DiscountBadge`) + Settings "Exchange rates" card

### Checkpoint B
- [ ] Browser QA pass (ego-browser subagent, desktop + phone) of the catalog pages, the picker and the rates card; owner looks

### Checkpoint C
- [ ] CI green; both specs' Success Criteria met; spec statuses → implemented
- [ ] Owner review; merge PR; release

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| `reqwest` pulls in `aws-lc-rs` (rustls default provider), which may not cross-compile for riscv64 / ppc64le / s390x | High | Use rustls with the `ring` provider only; `cargo tree -i aws-lc-sys` must be empty; Task 3 is only done when all 6 image jobs are green |
| Rate source down or changes its format | Med | Keep last good rates; strict parse rejects anything unexpected; URL configurable; Settings card shows the error |
| Month clamping bugs (Jan 31, Feb 29) roll due dates wrong | Med | Each step computed from the stored date + n × months; table tests for every edge |
| Drawer with 9 entries + Sign out too tall at 320 px | Med | Drawer scrolls; matrix checks overflow and touch targets at 320/360 |
| Test-only picker page leaks into the production build | Med | Gate it at build time (dev/e2e only); a check in Task 5 that `dist/client` contains no trace of it |
| Matrix gets slower with 4 more routes | Low | Same per-route test shape; budget stays < 5 min, measured in Task 4 |
| Sweep deactivates items because "today" is UTC | Low | Decided (UTC); documented in the spec; can add `HOSTLEDGER_TIMEZONE` later |

## Open Questions

- None blocking.
