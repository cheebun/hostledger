# Tasks: services — Part 1

Spec: [SPEC-services](../docs/spec/SPEC-services.md) · Plan: [tasks/plan.md](plan.md)

Definition of done for every task: `make test && make lint` green (clippy `-D warnings`, fmt); for dashboard tasks
also `pnpm --dir dashboard typecheck`, `test`, `build`, `e2e`, with the full e2e time recorded (local, and the slowest
CI job's e2e step once pushed; budget 5 min per CI job). Tests written first for every behaviour. No
`unwrap()`/`expect()` outside tests; integer money only; both migration dirs in lockstep; PG code paths compile; no
commit mixes `crates/` and `dashboard/`; root-level changes (CI workflow) in their own commit; no new dependency;
strings in `src/strings.ts`; existing servers tests unchanged (import paths only).

---

## Task 1: shared `common` module

**Description:** Move what servers keeps privately but every service type needs into `src/common.rs`: short-text,
notes, labels (dedupe, ≤ 64), IPs (≤ 256, `IpAddr`, canonical, `ips.N` duplicates) and owned-since validation; the
catalog-id check before insert / update and the FK-violation mapping (a `Ref` table per type); the row readers
(`text_at`, `flag_at`, `date_at`, `term_at`, `price`); the price and computed-money JSON fields (`display_currency`,
`monthly_cents`, `yearly_cents`, `discount`); list parameter parsing and id parsing. Servers calls the shared code.
No behaviour change.

**Acceptance criteria:**
- [x] Every existing servers test (unit, `servers_*` integration) passes without edits
- [x] Unit tests for the moved helpers live next to them in `common.rs` (moved, not duplicated);
      servers' own tests stay unedited as the guard, so the `fk_violation` cases remain in `servers/repo.rs`
- [x] `servers/model.rs`, `repo.rs`, `handlers.rs` keep only server-specific code

**Verification:** `make test && make lint`
**Dependencies:** None
**Files:** `src/common.rs`, `src/servers/{model,repo,handlers}.rs`, `src/lib.rs`
**Scope:** M

---

## Task 2: migration + validation

**Description:** Migration `0006_services` in both dirs: `domains` (`name` UNIQUE, `registrar_id` NOT NULL →
providers, `ns1..3`, pricing columns without `initial_*`, `active`, `owned_since`, `notes`, timestamps),
`misc_services` (`provider_id` NULL → providers), `domain_labels`, `domain_ips`, `misc_labels`, `misc_ips`, indexes
per the spec. `src/domains/model.rs`: request → `DomainInput`: name rules (trim, trailing dot, lower-case, ≥ 2 labels,
label 1–63 of letters / digits / `-` with no edge hyphen, ≤ 253, last label not all digits), `suffix()`, NS with the
same rules, registrar required, price / original, shared labels / IPs / owned-since / notes. `src/misc/model.rs`: name
1–255 no control characters, optional provider, the rest shared.

**Acceptance criteria:**
- [x] Unit tests for every rule in the spec's Validation section, incl. `Bücher.Example.` → `bücher.example`,
      `xn--bcher-kva.example` kept, 63 / 64-char label, 253 / 254-char name, `203.0.113.4` refused, edge hyphens
- [x] `suffix`: `example.com` → `com`, `example.co.uk` → `co.uk`
- [x] `promo` / `flash` / `initial_price_cents` in a request are ignored
- [x] Migrations apply on an empty SQLite DB and twice idempotently; a raw duplicate `name` insert fails

**Verification:** `make test && make lint`
**Dependencies:** Task 1
**Files:** `migrations/{sqlite,postgres}/0006_services.sql`, `src/domains/{mod,model}.rs`, `src/misc/{mod,model}.rs`, `src/lib.rs`
**Scope:** M (two `mod.rs` files are one line each)

---

## Task 3: storage

**Description:** `src/domains/repo.rs` and `src/misc/repo.rs`: create, update (row + replace labels / IPs via
`attach` with the four new descriptors), get, list (`status`, `limit`, `offset`, `total`; ordered by lower-case name,
id; labels and IPs batch-loaded), delete; unknown registrar / provider / label → field errors before the write; a
duplicate domain name → `fields.name` "already exists" from the pre-check and from a unique violation. Register in
`catalogs::usage` (domains.registrar_id, misc_services.provider_id, domain_labels / misc_labels.label_id) and
`pricing::due::TABLES` (`domains`, `misc_services`).

**Acceptance criteria:**
- [x] Round-trip with every field for both types; update replaces labels and IPs exactly, IPs in the order sent
- [x] A bad label id leaves no row on create and the old labels on update
- [x] Duplicate domain name in another case → `422 fields.name`; a unique violation (pre-check bypassed) maps the same
- [x] Delete cascades labels / IPs; `used` counts servers + domains + misc; deleting a used provider or label → `409`
- [x] Due sweep rolls an auto-renew domain and deactivates a non-renewing misc service
- [x] List paging, `total`, status; query count independent of page size for both types

**Verification:** `make test && make lint`
**Dependencies:** Task 2
**Files:** `src/domains/repo.rs`, `src/misc/repo.rs`, `src/catalogs/usage.rs`, `src/pricing/due.rs`, `tests/services_repo.rs`
**Scope:** M

---

## Task 4: HTTP API

**Description:** `src/domains/handlers.rs`, `src/misc/handlers.rs`: `GET /api/{type}` (params → `422`),
`GET/PUT/DELETE /api/{type}/{id}`, `POST /api/{type}`, JSON per the spec (`suffix`, `registrar` / `provider`
objects, computed money from the shared helper, one rates load per request). Wire into `src/http/mod.rs`.

**Acceptance criteria:**
- [x] `201` / `200` / `204` / `404` / `422` per route and type; misc with `provider_id: null` → `provider: null`
- [x] Computed money with seeded rates: recurring, `one_time` (nulls), missing rate (nulls), discount
- [x] Signed out `401`; Bearer allowed without CSRF; cookie write without CSRF `403`
- [x] Curl walk-through for Checkpoint A recorded

**Verification:** `make test && make lint`; curl against `make run`
**Dependencies:** Task 3
**Files:** `src/domains/handlers.rs`, `src/misc/handlers.rs`, `src/http/mod.rs`, `tests/services_api.rs`
**Scope:** M

---

## Checkpoint A
- [x] All green; curl walk-through recorded in the PR description

---

## Task 5: e2e budget

**Description:** `.github/workflows/ci.yml`: the `dashboard-e2e` matrix from 2 jobs running quarters (1 4 / 2 3) to
3 jobs running sixths (1 6 / 2 5 / 3 4) with `--shard=$q/6`; the merge job and the "every shard passed" check cover
all three. typecheck / vitest stay on job 1. Comment updated. Commit `ci(ci): …` on its own.

**Acceptance criteria:**
- [x] CI green; per-job e2e step time recorded before (2m57s / 3m41s at 89575d2) and after (2m01s / 2m37s / 1m48s at
  57e77f4, CI run 50314688586)
- [x] The merged HTML report contains every test once (count equals a local full run): the merge only runs on a
  failure, so checked per shard instead: CI ran 61 / 61 / 64 / 58 / 60 / 60 tests in sixths 1–6, equal to local
  `playwright test --list --shard=k/6`; the sum 364 = 349 listed locally + the 3 setup tests repeated in 5 more sixths

**Verification:** CI run on the PR
**Dependencies:** Checkpoint A
**Files:** `.github/workflows/ci.yml`
**Scope:** S

---

## Task 6: shared form parts

**Description:** Move out of `ServerForm.tsx` / `servers/form.ts` into `src/components/service/`: `PriceSection`
(price, auto-renew, due date with a label prop, original price), `AttachSection` (labels picker, IP chips with
`checkIp`, notes), and the shared form logic (`form.ts`: price ↔ request, labels / IPs / notes mapping, `clearErrors`,
the base `422` path table + first-error focus). Servers uses them with its own extra paths. No visible change.

**Acceptance criteria:**
- [x] servers vitest and e2e pass unchanged (only import paths may change); moved tests move with the code:
  servers tests untouched (`servers/form.ts` re-exports `checkIp` / `clearErrors`, so their tests stay where they
  are); new `components/service/form.test.ts`; vitest 295 → 304; CI run 50317066271 green at dec5a16, e2e
  2m00s / 2m41s / 1m54s
- [x] `ServerForm.tsx` keeps only its Server / Specs / Status sections and wiring (plus the servers-only Initial price
  inside the shared Price section); `Section` / `TextField` / `Message` moved to `components/service/fields.tsx`

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 5
**Files:** `dashboard/src/components/service/{PriceSection,AttachSection}.tsx`, `dashboard/src/components/service/form{,.test}.ts`, `dashboard/src/servers/{ServerForm.tsx,form.ts}`
**Scope:** M

---

## Task 7: shared detail parts

**Description:** Move the Price, Labels, IPs and Notes cards and the delete button + Alert Dialog out of
`_app.servers.$id.index.tsx` into `src/components/service/`, with the due-date label and the delete call / redirect
as props. No visible change.

**Acceptance criteria:**
- [x] servers e2e (detail, delete, matrix) passes unchanged: no test edited; vitest 304 → 304; CI run 50318685553
  green at 8c5290e, e2e 2m41s / 2m05s / 2m12s

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 6
**Files:** `dashboard/src/components/service/{DetailCards,DeleteButton}.tsx`, `dashboard/src/routes/_app.servers.$id.index.tsx`
**Scope:** S

---

## Task 8: domains form logic and API client

**Description:** `src/domains/schemas.ts` (Zod item + list), `api.ts` (queries, mutations, invalidation),
`form.ts`: defaults (active on, term Annual, USD), item → form, form → request (no promo / flash / initial fields),
`checkDomainName` with the core's rules and the same case table, domain-specific `422` paths (`name`,
`registrar_id`, `ns1..3`).

**Acceptance criteria:**
- [x] vitest for each helper; the domain-name case table matches Task 2's cases one for one: 12 good + 17 bad,
  no disagreement; vitest 304 → 347; CI run 50321617201 green at beedbb2, e2e 2m16s / 2m46s / 1m43s

**Verification:** typecheck, vitest
**Dependencies:** Task 7
**Files:** `dashboard/src/domains/{schemas,api,form,form.test}.ts`, `dashboard/src/strings.ts`
**Scope:** S

---

## Task 9: domain form

**Description:** `src/domains/DomainForm.tsx`: *Domain* (Name, Registrar picker, NS1–3; `autocapitalize="none"`,
`spellcheck=false`, checked on blur), shared *Price* with "Expires", *Status* (Active, Owned since), shared
*Labels / IPs / Notes*. Routes `/domains/new` and `/domains/$id/edit` (the `/domains` placeholder becomes
`_app.domains.index.tsx` with a "New domain" link). Save → detail.

**Acceptance criteria:**
- [x] e2e: create with registrar and a label created in place, NS, IPv4 + IPv6, notes → saved; edit replaces labels / IPs
- [x] e2e: duplicate name in another case → the core's `422` under Name with focus (not mocked); form at 320 px no overflow
- [x] The due date reads "Expires"; no Promo / Flash / Keep / initial price inputs: `e2e/domains.spec.ts` 5 tests ×
  2 browsers; vitest 347; CI run 50323999017 green at 5beea9c, e2e 2m17s / 2m01s / 2m13s. `/domains/$id` is a
  heading-only stand-in (Save target) until Task 10

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 8
**Files:** `dashboard/src/domains/DomainForm.tsx`, `dashboard/src/routes/{_app.domains.index,_app.domains.new,_app.domains.$id.edit}.tsx` (replacing `_app.domains.tsx`), `dashboard/src/strings.ts`, `dashboard/e2e/domains.spec.ts`
**Scope:** M

---

## Task 10: domain detail, list, matrix

**Description:** `/domains/$id`: heading, Inactive badge, *Domain* card (registrar, nameservers, owned since), shared
cards ("Expires"), Edit and Delete. `src/components/service/SimpleList.tsx`: table ≥ `md` (Name, Registrar /
Provider, Price, Expires / Next due, flags) and cards below, inactive marked, rows link to detail; `/domains` uses it
with `limit=1000`. e2e setup seeds a domain with long values; the matrix adds `/domains/new`, `/domains/<id>`,
`/domains/<id>/edit`.

**Acceptance criteria:**
- [x] e2e: detail shows every saved field and computed money; delete confirms and returns to the list
- [x] List: the seeded domain as a row ≥ `md` and a card below; unknown id → not-found page
- [x] Matrix green on both browsers; local and slowest-CI-job e2e time recorded (< 5 min per job): `domains.spec.ts`
  +8 tests, matrix +3 routes (9 tests), setup +1 seed; vitest 348; local domains + matrix + compat subset 66 tests
  in 1.9 min (2 workers); CI run 50328341913 green at 78bafcb, e2e 2m17s / 3m09s / 2m40s (slowest 3m09s)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 9
**Files:** `dashboard/src/routes/_app.domains.$id.index.tsx`, `dashboard/src/components/service/SimpleList.tsx`, `dashboard/src/routes/_app.domains.index.tsx`, `dashboard/e2e/{admin.ts,auth.setup.ts,matrix.spec.ts,domains.spec.ts}`, `dashboard/src/strings.ts`
**Scope:** M

---

## Task 11: misc logic and form

**Description:** `src/misc/{schemas,api,form}.ts` (defaults, mapping with nullable `provider_id`, `422` paths),
`CatalogPicker` gains an opt-in "No provider" option (single mode only; existing pickers unchanged),
`src/misc/MiscForm.tsx` (*Service*: Name, Provider; shared Price, Status, Labels / IPs / Notes). Routes
`/services/new`, `/services/$id/edit`; the `/services` placeholder becomes `_app.services.index.tsx`.

**Acceptance criteria:**
- [x] vitest: mapping incl. null provider; picker "No provider" option logic (`misc/form.test.ts`,
  `catalogs/picker-none.test.ts`; vitest 365)
- [x] e2e: create with a provider created in place and a label → saved; edit to "No provider" → saved; `422` inline; 320 px no overflow
  (`misc.spec.ts` 5 tests × 2 browsers; keyboard in the popup, tap in the phone sheet)
- [x] servers and domain picker e2e unchanged; CI run 50333291920 green at ffae4a9, e2e 2m41s / 2m28s / 2m37s
  (slowest 2m41s)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 10
**Files:** `dashboard/src/misc/{schemas,api,form,form.test}.ts`, `dashboard/src/misc/MiscForm.tsx`, `dashboard/src/components/catalog/CatalogPicker.tsx`, `dashboard/src/routes/{_app.services.index,_app.services.new,_app.services.$id.edit}.tsx`, `dashboard/src/strings.ts`, `dashboard/e2e/misc.spec.ts`
**Scope:** M (route files are a few lines each)

---

## Task 12: misc detail, list, matrix

**Description:** `/services/$id`: heading, Inactive badge, *Service* card (provider or "None", owned since), shared
cards, Edit and Delete. `/services` with `SimpleList` (Provider, Next due). e2e setup seeds a misc service with long
values and no provider; the matrix adds `/services/new`, `/services/<id>`, `/services/<id>/edit`.

**Acceptance criteria:**
- [x] e2e: detail shows every saved field; delete confirms and returns to the list
  (`misc.spec.ts` "the service detail page and list", 8 tests × 2 browsers; provider "None" on detail and list)
- [x] Matrix green on both browsers; local and slowest-CI-job e2e time recorded (< 5 min per job): local
  misc 1m12s, matrix + compat + domains 7m33s (`--workers=2`, loaded machine); CI run 50337063502 green at
  04b39d2, e2e 3m19s / 3m33s / 2m22s (slowest 3m33s)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 11
**Files:** `dashboard/src/routes/{_app.services.$id.index,_app.services.index}.tsx`, `dashboard/e2e/{admin.ts,auth.setup.ts,matrix.spec.ts,misc.spec.ts}`, `dashboard/src/strings.ts`
**Scope:** M

---

## Checkpoint B
- [x] ego-browser QA subagent at 1440 / 1024 / 768 / 390 / 320, light + dark: domains and services lists, create,
      edit, detail, delete; servers form / detail / list smoke check; owner looks — QA on abe8622 across 15 routes ×
      5 widths × light / dark: 0 blockers, 0 majors. Fixed: picker Enter after typing (54b5c89), SimpleList column
      widths at 768 (1791ed6). Not a bug: "saves" can differ from per-year by 1 cent, since each amount is converted
      and rounded once (already so in 0.6.0)

---

## Checkpoint C
- [x] CI green with every e2e job within 5 min; Part 1 Success Criteria (1–7, 10) met; spec status → "Part 1 implemented"
      — CI run 50346200362 green at 1791ed6, e2e 2m41s / 3m35s / 2m55s (slowest 3m35s); criteria mapped to tests in
      the spec
- [x] Owner review; merge PR (rebase); release (core 0.7.0, dashboard 0.7.0 expected)
      — PR #15 merged as 1a76f8e; release PR #16 merged as b242f4a; tags core-v0.7.0, dashboard-v0.7.0
