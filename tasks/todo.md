# Tasks: servers — Part 1

Spec: [SPEC-servers](../docs/spec/SPEC-servers.md) · Plan: [tasks/plan.md](plan.md)

Definition of done for every task: `make test && make lint` green (clippy `-D warnings`, fmt); for dashboard tasks
also `pnpm --dir dashboard typecheck`, `test`, `build`, `e2e`. Tests written first for every behaviour. No
`unwrap()`/`expect()` outside tests; integer money and sizes only; both migration dirs in lockstep; PG code paths
compile; no commit mixes `crates/` and `dashboard/`; no new dependency; strings in `src/strings.ts`.

---

## Task 1: migration + validation

**Description:** Migration `0005_servers` in both dirs (`servers` with the pricing columns, required
`provider_id` / `location_id` / `os_id`, flags with their defaults, `CHECK (flash = 0 OR promo = 1)` / PG
`CHECK (NOT flash OR promo)`; `server_disks`, `server_labels`, `server_ips`; indexes per the spec).
`src/servers/model.rs`: request types and validation into a `ServerInput` — hostname, plan, catalog ids required,
virt / network type / media enums, CPU, sizes in MB, ≤ 32 disks, labels (≤ 64, deduped), IPs (≤ 256, `IpAddr`,
canonical form, duplicate → `ips.N`), owned-since date, notes ≤ 10 000; Flash ⇒ Promo; `initial_*` refused on create,
copied from the price; accepted on update. Rename the pricing library's error keys to `price_cents`,
`original_price_cents`, `initial_price_cents`.

**Acceptance criteria:**
- [x] Unit tests for every rule in the spec's Validation section, incl. `2001:DB8:0::1` → `2001:db8::1` and its duplicate
- [x] `flash: true, promo: false` → valid, promo true; `initial_price_cents` on create → `fields.initial_price_cents`; create without → initial = price
- [x] Migrations apply on an empty SQLite DB and twice idempotently; a raw insert with flash = 1, promo = 0 fails the CHECK
- [x] Pricing tests updated for the renamed keys, nothing else in pricing changes

**Verification:** `make test && make lint`
**Dependencies:** None
**Files:** `migrations/{sqlite,postgres}/0005_servers.sql`, `src/servers/{mod,model}.rs`, `src/pricing/mod.rs`, `src/lib.rs`
**Scope:** M

---

## Task 2: storage

**Description:** `src/attach.rs`: a `LabelTable` / `IpTable` descriptor (compile-time table and owner-column names)
with `replace_labels`, `replace_ips` (inside a caller's transaction) and batch `load_labels`, `load_ips` for a set of
owner ids. `src/servers/repo.rs`: create, update (row + replace disks / labels / IPs), get, list
(`status`, `limit`, `offset`, `total`; ordered by lower-case hostname, id; children batch-loaded), delete; unknown
provider / location / OS / label ids → field errors before the insert. Register `servers` in `catalogs::usage`
(provider, location, OS, `server_labels.label_id`) and `pricing::due::TABLES`.

**Acceptance criteria:**
- [x] Round-trip of a server with every field; update replaces disks, labels, IPs exactly and keeps their order
      (disks and IPs as sent; labels by name, since `server_labels` has no id column to order by)
- [x] A failing step (bad label id) leaves no server row on create and the old children on update
- [x] Delete cascades disks / labels / IPs; catalog `used` counts servers; deleting a used provider or label → `409`
- [x] Due sweep rolls an auto-renew server and deactivates a non-renewing one
- [x] List: paging, `total`, status filter; query count independent of page size (`tests/servers_list_queries.rs`)

**Verification:** `make test && make lint`
**Dependencies:** Task 1
**Files:** `src/attach.rs`, `src/servers/repo.rs`, `src/catalogs/usage.rs`, `src/pricing/due.rs`, `src/lib.rs`, `tests/servers_repo.rs`
**Scope:** M

---

## Task 3: HTTP API

**Description:** `src/servers/handlers.rs`: `GET /api/servers` (params validated → `422`), `GET/PUT/DELETE
/api/servers/{id}`, `POST /api/servers`. Response JSON per the spec incl. catalog `{id, name}` objects and computed
`display_currency` (USD), `monthly_cents`, `yearly_cents`, `discount`, `initial_change_bp` from the stored rates (one
load per request). Wire into `src/http/mod.rs`.

**Acceptance criteria:**
- [x] `201` / `200` / `204` / `404` / `422` per route; `POST` with flash and without promo → `201`, promo true
- [x] Computed money with seeded rates: recurring, `one_time` (nulls), missing rate (nulls), discount and initial change
- [x] Signed out `401`; Bearer allowed without CSRF; cookie write without CSRF `403`
- [x] Curl walk-through for Checkpoint A recorded

**Verification:** `make test && make lint`; curl against `make run`
**Dependencies:** Task 2
**Files:** `src/servers/handlers.rs`, `src/servers/mod.rs`, `src/http/mod.rs`, `tests/servers_api.rs`
**Scope:** M

---

## Checkpoint A
- [x] All green; curl walk-through recorded in the PR description

---

## Task 4: primitives + CatalogPicker

**Description:** Copy in coss ui Combobox, Select, Checkbox, Switch, Textarea (`shadcn` CLI via `pnpm dlx`; refuse
any added package). Review each for `<style>` elements and inline `style=""` in markup. `src/components/catalog/
CatalogPicker.tsx`: single and multi mode, case-insensitive filter, `Create "<typed>"` only when nothing matches
(calls `POST /api/catalogs/{kind}` and selects the result), keyboard-operable, 44 px targets, full-height sheet below
`md`. Replace the servers empty state with a "New server" link and add `/servers/new` showing the Server section
(hostname + three pickers) without save.

**Acceptance criteria:**
- [x] vitest: filter and create-option logic
- [x] e2e on `/servers/new`: create-in-place selects the new entry; keyboard only works; phone sheet at 320 / 390 px on chromium and webkit; zero CSP violations
- [x] Matrix green with `/servers/new` added

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Checkpoint A
**Files:** `dashboard/src/components/ui/{combobox,select,checkbox,switch,textarea}.tsx`, `dashboard/src/components/catalog/CatalogPicker{,.test}.tsx`, `dashboard/src/routes/{_app.servers,_app.servers.new}.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/servers.spec.ts`
**Scope:** M (five copied files are review, not authoring)

---

## Task 5: price form components

**Description:** `src/components/price/`: `PriceField` (amount `inputmode="decimal"`, currency select from
`GET /api/currencies`, term select), `AutoRenewSwitch` (hidden for `one_time`), `OriginalPriceField` (collapsed until
used, all or none), `DiscountBadge`; `src/lib/money.ts`: `formatMoney` (Intl, en-US) and amount parsing (one rule for
`12.5` / `12,50`, tested). Mounted in the `/servers/new` Price section.

**Acceptance criteria:**
- [x] vitest: `formatMoney`, amount parsing edges, original-price all-or-none
- [x] e2e: auto-renew hides for `one_time`; original price expands and validates all-or-none

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 4
**Files:** `dashboard/src/components/price/{PriceField,AutoRenewSwitch,OriginalPriceField,DiscountBadge}.tsx`, `dashboard/src/lib/money{,.test}.ts`, `dashboard/src/routes/_app.servers.new.tsx`, `dashboard/src/strings.ts`
**Scope:** M

---

## Task 6: form logic and API client

**Description:** `src/servers/schemas.ts` (Zod for the server JSON and list), `src/servers/api.ts` (queries and
mutations), `src/servers/form.ts`: defaults (active, keep on), server → form values, form values → request
(no `initial_*` on create), Flash ⇒ Promo (checking Flash sets Promo; Promo disabled while Flash is on), size units
MB / GB / TB ↔ MB, IP check matching the core rules.

**Acceptance criteria:**
- [x] vitest for each helper, incl. size round-trips, IPv6 canonical duplicates, create request without initial price

**Verification:** typecheck, vitest
**Dependencies:** Task 5
**Files:** `dashboard/src/servers/{schemas,api,form,form.test}.ts`
**Scope:** S

---

## Task 7: full server form

**Description:** `src/servers/ServerForm.tsx` with the spec's five sections (two columns ≥ `lg`): specs with disk
rows (add / remove), Status with Flash right after Promo, labels picker (multi), IP chips, notes. Create on
`/servers/new`, edit on `/servers/$id/edit` (initial price shown collapsed). `422` messages under their fields, first
one focused; other errors in an alert. Save → detail route.

**Acceptance criteria:**
- [x] e2e: create with every section (incl. a label created in place, IPv4 + IPv6, two disks, notes) → saved; edit replaces labels / IPs / disks
- [x] e2e: Flash checks Promo and disables it; unchecking Flash enables Promo; no initial-price input on create, shown on edit
- [x] e2e: a `422` (the core's own "required" for provider / location / OS, not mocked) lands under its field with focus; form at 320 px has no overflow

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 6
**Files:** `dashboard/src/servers/ServerForm.tsx`, `dashboard/src/routes/{_app.servers.new,_app.servers.$id.edit}.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/servers.spec.ts`
**Scope:** M

---

## Task 8: detail, delete, list, matrix

**Description:** `/servers/$id`: heading, flag badges, Server / Specs / Price / Labels / IPs / Notes cards (notes as
text with line breaks), monthly / yearly or "not converted", `DiscountBadge`, initial-price change; Edit and Delete
(Alert Dialog → list). `/servers`: "New server", table ≥ `md` (Hostname, Provider, Location, Price, Next due, flags),
cards below, inactive marked, `limit=1000`. e2e setup seeds a server with long values (253-char hostname, IPv6, long
notes); the matrix adds `/servers/<id>` and `/servers/<id>/edit`.

**Acceptance criteria:**
- [x] e2e: detail shows every saved field and computed money; delete confirms and returns to the list
- [x] List shows the seeded server as a table row ≥ `md` and a card below; unknown id → not-found page
- [x] Matrix green with the three server routes on both browsers; full e2e time recorded (< 5 min): 276 tests,
  3.6 min locally (218 s wall clock incl. the cached core build), 2026-12-18

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 7
**Files:** `dashboard/src/routes/{_app.servers,_app.servers.$id}.tsx`, `dashboard/src/servers/ServerList.tsx`, `dashboard/e2e/{auth.setup.ts,matrix.spec.ts,servers.spec.ts}`, `dashboard/src/strings.ts`
**Scope:** M

---

## Checkpoint B
- [x] ego-browser QA subagent at desktop and phone width (1440 / 390 / 320, light + dark): list, create, edit, detail, delete; owner looks (owner passed 2026-12-18)
  - QA 2026-12-18 (ego-browser, 1440/390/320, light+dark): 2 bugs + 4 minor fixed in 4f66b93

---

## Checkpoint C
- [x] CI green; Part 1 Success Criteria (1–7, 10) met; spec status → "Part 1 implemented"
- [ ] Owner review; merge PR (rebase); release (core 0.5.0, dashboard 0.5.0 expected)
