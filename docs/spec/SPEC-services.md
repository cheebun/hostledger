# Spec: services — V1

Status: approved 2026-12-18 (owner decisions + delegated lead defaults); Part 1 implemented 2026-12-19 (in 0.7.0);
Part 2 lead defaults added 2026-12-19; Part 2 implemented 2026-12-21 (in 0.8.0)
Module: `services` ([capability map](capability-map.md)); builds on [SPEC-servers](SPEC-servers.md),
[SPEC-catalogs](SPEC-catalogs.md) and [SPEC-pricing](SPEC-pricing.md). Requirements 4, 5, 7, 9, 10, 13 and 14 in the
[intent](../intent/hostledger.md).

## Objective

The two remaining service types, **domains** and **misc services**, built on the servers pattern: one form that
saves the item with its price, labels, IPs and notes in one request; a detail page; a list and a stat row. The code
servers already has is generalised and reused, not copied: label / IP storage (`attach`), validation and money
helpers, form sections, detail cards, and in Part 2 the dense list and the stat row. Servers behaviour and its tests
do not change.

One spec, **two PRs and two releases** (owner decision 2026-12-18, as for servers):
- **Part 1 (→ 0.7.0)**: tables, API, create/edit forms, detail pages and a simple list for both types; the shared
  `attach` storage reused (`domain_labels`, `domain_ips`, `misc_labels`, `misc_ips`); catalog usage and due-sweep
  registrations.
- **Part 2 (→ 0.8.0)**: dense lists and stat rows for both types through components generalised from servers, plus
  `GET /api/domains/stats` and `GET /api/misc/stats`.

## Decisions (owner, 2026-12-18)

1. **Domain fields**: domain name as **one field including the suffix** (`example.com`; the suffix is derived for
   search and sort), registrar (Providers catalog, **required**, create-in-place picker), NS1 / NS2 / NS3 (optional,
   validated as host names), owned since, active, the shared price fields with original price and auto-renew,
   labels, notes, IPs.
2. **Misc service fields**: name, provider (Providers catalog, **optional**), owned since, active, the shared price
   fields with original price and auto-renew, labels, notes, IPs.
3. **No Promo / Flash on domains or misc** (as in the previous app). Intent requirement 4 already limits Flash to
   service types that have Promo, so the intent needs no change. No Keep (requirement 8 is servers only) and no
   initial price (requirement 6 is servers only).
4. **Lists and stats like servers, reusing the servers components** (Part 2): dense list with search, scalar-only
   sort, status tabs whose counts follow the search, column chooser whose Reset restores columns and widths,
   drag-resize (48 px minimum, sideways scroll inside the table frame), choices persisted per type under its own
   `localStorage` key; stat row **Total · Active · Monthly · Yearly** (no Keep). The servers list and stat row are
   generalised rather than copied; servers behaviour and tests stay as they are.
5. **One spec, two PRs / two releases**: Part 1 → 0.7.0, Part 2 → 0.8.0 (scope above).

## Lead defaults (2026-12-18, owner may override)

6. **Expiry = next due date.** For a domain the price's `next_due_date` *is* the expiry date: one stored field,
   labelled **"Expires"** in the domain form, detail page and list. No second date column, so the auto-renew sweep and
   the expiry never disagree (auto-renew on: the date rolls a term forward; off: the domain turns inactive once
   expired). The API key stays `next_due_date`, the same contract as every service type.
7. **URLs**: the nav keeps its existing entries — **Domains** at `/domains` and **Services** at `/services` (the misc
   services page). The API uses `/api/domains` and `/api/misc`: in the API "services" would be ambiguous (servers and
   domains are services too, and the module itself is called `services`), and `misc` matches the tables
   (`misc_services`, `misc_labels`, `misc_ips`). UI text calls a misc item a "service" ("New service").
8. **Domain names are stored lower-case, Unicode as typed, not converted to punycode.** Domain names are
   case-insensitive, so lower-casing loses nothing and makes uniqueness a plain `UNIQUE` on both backends (the core
   lower-cases, so SQLite and PostgreSQL agree). Converting between Unicode and punycode needs an IDNA library, a new
   dependency, and the owner reads names in their Unicode form; `xn--…` names typed in ASCII stay ASCII.
   `shortcut: bücher.example and xn--bcher-kva.example are two different entries and label lengths count characters,
   not encoded bytes; add IDNA conversion (new dependency → ask) if that ever matters.`
9. **Domain names are unique** (case-insensitive, through the stored lower-case form); misc names are not (two
   "Backup" plans at different providers are normal).
10. **Suffix** = everything after the first label (`example.co.uk` → `co.uk`, `example.com` → `com`), matching how
    the previous app stored name and extension apart. Computed by the core and returned read-only as `suffix`; no
    public-suffix list (it would be a dependency).
11. **Short hostnames**: servers only; the domains and misc toolbars have no such toggle.
12. **Default columns** (Part 2). Domains: Domain, Registrar, Price, Expires, Labels, flags; optional: Suffix,
    Nameservers, IPs, Yearly, Discount, Owned since. Misc: Name, Provider, Price, Next due, Labels, flags; optional:
    IPs, Yearly, Discount, Owned since. The flags column shows Inactive and Auto-renew badges and does not sort.
13. **Delete** is a hard delete after a confirmation dialog (as servers); "inactive" keeps a dropped item.
14. **Optional provider in the picker**: the single `CatalogPicker` gains a "No provider" option at the top, used by
    the misc form only (the server and domain pickers stay required and unchanged).
15. **e2e budget** (5 min per CI job): Part 1 adds six routes to the matrix, so the e2e run goes from two CI jobs
    (quarters) to three (sixths, each job one chromium and one webkit sixth); no check is narrowed or dropped. The
    extra runner setup minutes are accepted (as servers decision 17).

## Part 2 lead defaults (2026-12-19, owner may override)

16. **Column ids, order and default widths** (px; the chooser and the table use this order, defaults first; the first
    column is always on, like Hostname). Domains: `name` "Domain" 260, `registrar` 140, `price` 150, `expires` 120,
    `labels` 160, `flags` 150; optional `suffix` 100, `nameservers` 220, `ips` 180, `yearly` 120, `discount` 100,
    `owned_since` 120. Misc: `name` "Name" 240, `provider` 140, `price` 150, `next_due` 120, `labels` 160, `flags`
    150; optional `ips` 180, `yearly` 120, `discount` 100, `owned_since` 120.
17. **Sort keys**, scalar columns only: name; registrar / provider by name (a misc service without one sorts last);
    price by `monthly_cents` (`one_time` and not converted last); expires / next due by `next_due_date`; suffix by
    suffix, then name; yearly by `yearly_cents`; discount by `off_percent`; owned since. Labels, IPs, Nameservers (up
    to three values) and flags do not sort. Ties by name (case-insensitive, numeric, as servers), then id; without
    `sort` the rows keep the core's order.
18. **URL**: `/domains` and `/services` take `?status=&q=&sort=&dir=` exactly as `/servers` (default `status=active`;
    defaults left out of the URL; garbage → defaults; `dir` without a valid `sort` is dropped); `sort` values are the
    column ids above.
19. **Stored choices**: `{visible, widths}` under the type's key (no short hostnames). Servers keeps its key and stored
    shape, so choices already saved in a browser survive the refactor.
20. **Cut cells as servers**: one line ending in an ellipsis, the full value on the detail page and in the cards below
    `md`; no `title` tooltip on any cell (servers has none, and adding one would change servers). The Part 1 list's
    name `title` goes away with that list. Owner confirmed 2026-12-21.
21. **The Part 1 `SimpleList` is deleted** once both pages use the dense list; its `InactiveBadge` (used by the detail
    pages) moves to the shared flags component. The dense lists load with `limit=1000` as servers does (the Part 1
    `shortcut` stays).
22. **Phone cards match servers**: name (wraps), registrar / provider ("None" for a misc service without one), price
    · "Expires <date>" / "Due <date>" (the misc card says "Due", as the servers card does; corrected 2026-12-21 from
    "Next due"), then the Inactive and Auto-renew badges. Columns and widths apply to the table only.
23. **Stat row grid**: two per row below `lg`, four from `lg` (three at `md` would leave one alone); a failed stats
    request shows the same inline alert as servers.
24. **e2e budget** (extends decision 15): Part 2 adds the list checks for two types. Every dashboard task records the
    slowest CI job's e2e step; once it passes about 4.5 min, CI goes to 4 jobs × 2 eighths before the next task. No
    check is narrowed or dropped.

## Data (migration `0006_services`, SQLite + PostgreSQL)

```
domains
  id PK, name TEXT NOT NULL UNIQUE,                       -- lower-case, as validated by the core
  registrar_id → providers NOT NULL,                       -- no ON DELETE: usage guard
  ns1 TEXT NULL, ns2 TEXT NULL, ns3 TEXT NULL,
  <pricing columns: price_cents, currency, term, next_due_date, due_day, auto_renew, original_*>   -- no initial_*
  active, owned_since TEXT NULL ('YYYY-MM-DD'), notes TEXT NOT NULL DEFAULT '',
  created_at BIGINT, updated_at BIGINT
misc_services
  id PK, name TEXT NOT NULL, provider_id → providers NULL,
  <pricing columns as domains>, active, owned_since, notes, created_at, updated_at
domain_labels  domain_id → domains ON DELETE CASCADE, label_id → labels (no cascade), PK (domain_id, label_id)
domain_ips     id PK, domain_id → domains ON DELETE CASCADE, address TEXT NOT NULL, UNIQUE (domain_id, address)
misc_labels    misc_id → misc_services ON DELETE CASCADE, label_id → labels, PK (misc_id, label_id)
misc_ips       id PK, misc_id → misc_services ON DELETE CASCADE, address TEXT NOT NULL, UNIQUE (misc_id, address)
indexes: domains(registrar_id); misc_services(provider_id); domain_labels(label_id); misc_labels(label_id);
         domain_ips(address); misc_ips(address)
```

- Column types as `0005_servers`: money `BIGINT` cents; `active` / `auto_renew` `INTEGER` 0/1 on SQLite, `BOOLEAN` on
  PostgreSQL; real foreign keys. Defaults: `active` 1, `auto_renew` 0.
- IPs keep the order sent (by id); labels are ordered by name, case-insensitively; an edit replaces each whole set.
- Registered: `catalogs::usage` gains `(providers, domains, registrar_id)`, `(providers, misc_services, provider_id)`,
  `(labels, domain_labels, label_id)`, `(labels, misc_labels, label_id)` (a misc service without a provider counts
  for none); `pricing::due::TABLES` gains `domains` and `misc_services`.
- Shared code: `attach` gets the four new descriptors; the helpers servers keeps privately today (labels / IPs / notes /
  owned-since validation, catalog-id checks before the foreign key, row readers, price JSON and computed money, list
  parameters) move into one shared core module used by all three types.

## Validation (422 `fields.*`; keys are the request field names)

- Domain `name`: trimmed, one trailing dot dropped, lower-cased; at least two labels separated by `.`; each label
  1–63 characters of letters (any script), digits or `-`, not starting or ending with `-`; the whole name ≤ 253
  characters; the last label not all digits (refuses IPv4 literals). Messages: "required", "not a valid domain name",
  "already exists" (checked before the insert; a unique violation from a race maps to the same message, never a 500).
- `ns1`, `ns2`, `ns3`: the same rules as a domain name, not unique, empty → null; each independent.
- Misc `name`: trimmed, 1–255 characters, no control characters; not unique.
- `registrar_id` required (missing → "required", unknown → "unknown provider"); misc `provider_id` optional
  (null / missing → none, unknown → "unknown provider").
- Price fields through `pricing::Price` / `OriginalPrice` (same keys as servers); no initial price.
- `labels`, `ips`, `owned_since`, `notes`: exactly the servers rules (≤ 64 labels deduplicated; ≤ 256 canonical,
  unique IPs; `YYYY-MM-DD`; notes ≤ 10 000 characters).
- Unknown request fields are ignored, as for servers (so `promo`, `flash`, `keep`, `initial_*` have no effect).

## HTTP API (session or Bearer; CSRF for cookie writes, per SPEC-auth)

`{type}` is `domains` or `misc`; each route exists for both.

| Route | Result | Part |
|---|---|---|
| `GET /api/{type}?status=&limit=&offset=` | `200 {"items":[…],"total":n}`; `status` `all` (default) / `active` / `inactive`; `limit` 1–1000 (default 100); ordered by lower-case name, then id; bad parameter → `422` | 1 |
| `GET /api/{type}/{id}` | `200` item; unknown → `404` | 1 |
| `POST /api/{type}` | `201` item; `422` | 1 |
| `PUT /api/{type}/{id}` | full replacement, `200` item; `422`; `404` | 1 |
| `DELETE /api/{type}/{id}` | `204`; labels and IPs go with it; `404` | 1 |
| `GET /api/{type}/stats` | `200 {"total","active","monthly_cents","yearly_cents","currency","not_converted"}` | 2 |

```
domain: {"id","name","suffix","registrar":{"id","name"},"ns1","ns2","ns3",        ← request sends registrar_id;
                                                                                     suffix is read-only
misc:   {"id","name","provider":{"id","name"}|null,                                ← request sends provider_id
both:    "price_cents","currency","term","next_due_date","auto_renew",
         "original_price_cents","original_currency","original_term",
         "active","owned_since","labels":[{"id","name"}],"ips":[…],"notes",        ← request sends label ids
         "created_at","updated_at",
         "display_currency":"USD","monthly_cents","yearly_cents",                  ← computed, read-only
         "discount":{"ratio_bp","off_percent","savings_cents","savings"}|null}
```

- Computed values and the batch loading (one query per page each for labels and IPs, no N+1) as for servers. Create
  and update run in one transaction; any failure leaves nothing half-written.
- Stats as servers' without Keep: `total`, `active`; sums over active recurring items in the display currency;
  `not_converted` = active recurring items left out for a missing rate.

## Dashboard

- **Routes**: `/domains`, `/domains/new`, `/domains/$id`, `/domains/$id/edit`; `/services`, `/services/new`,
  `/services/$id`, `/services/$id/edit`. Nav entries unchanged, active on their sub-pages. Unknown id → not-found page.
- **Shared parts** (Part 1), extracted from the server form and detail page with no visible change to servers: the
  Price section (`PriceField`, `AutoRenewSwitch`, due date with a per-type label, `OriginalPriceField`), the Labels /
  IPs / Notes section, the `422` → field mapping with first-error focus, the Price / Labels / IPs / Notes detail cards,
  and the delete confirmation.
- **Domain form**, sections: *Domain* (Name, Registrar picker, NS1, NS2, NS3), *Price* (due date labelled
  "Expires"), *Status* (Active, Owned since), *Labels / IPs / Notes*. Name and NS inputs `type="text"`,
  `autocapitalize="none"`, `spellcheck=false`, checked with the core's rules on blur. New domains start with the term
  Annual. **Misc form**: *Service* (Name, Provider picker with "No provider"), *Price*, *Status*, *Labels / IPs /
  Notes*. Both: two columns ≥ `lg`, one below; Save → detail page; errors as in the server form.
- **Detail pages**: the name as heading (wraps), an Inactive badge; cards *Domain* (registrar, nameservers, owned
  since) or *Service* (provider or "None", owned since), then Price (native price, monthly / yearly or "not
  converted", `DiscountBadge` with savings; "Expires" for domains), Labels, IPs, Notes (text, line breaks kept). Edit
  and Delete (Alert Dialog → list).
- **Part 1 list** (one shared component for both types): "New domain" / "New service"; a table ≥ `md` (Name,
  Registrar / Provider, Price, Expires / Next due, flags) and cards below `md`; inactive rows marked; rows link to
  their detail page. Loads with `limit=1000` (`shortcut: one request, no paging UI; page when anyone has more than
  1000 items`).
- **Part 2 list**: the servers dense list made generic (columns with cell, sort key and default width; search fields;
  tab filter; storage key) and used by all three types. Servers keeps its columns, short-hostnames toggle and key
  `hostledger:servers-list`; domains use `hostledger:domains-list`, misc `hostledger:misc-list`. Behaviour exactly as
  SPEC-servers Part 2 (tabs default Active with counts following the search; `?status=&q=&sort=&dir=` in the URL;
  sort asc → desc, nulls last, price by `monthly_cents`; chooser with Reset; resize by pointer and keys, double-click
  resets, min 48 px, frame scroll; Zod-checked prefs, garbage → defaults; cards below `md`). Search: domains over
  name, registrar, nameservers, labels, IPs; misc over name, provider, labels, IPs. Suffix sorts by suffix, then name.
- **Stat row** (Part 2), the servers stat row made generic: Total · Active · Monthly · Yearly from
  `/api/{type}/stats`; two per row on phones, four ≥ `lg`; "n not converted" when > 0.
- Strings in `src/strings.ts`; no new coss ui component is expected (any copied in is checked for inline `<style>`).

## Testing Strategy

- Rust (temp SQLite per test; PG variants compiled): CRUD with every field for both types; each validation rule
  (domain and NS names incl. Unicode, `xn--`, trailing dot, 63/64-char labels, 253/254-char names, IPv4 literal,
  upper-case stored lower-case); duplicate domain name → `422` incl. different case; misc without provider; unknown
  registrar / provider / label → `422` and nothing written; transaction rollback on a bad IP; `suffix` values; catalog
  `used` counts across servers + domains + misc and the `409` guard; delete cascades labels / IPs; due sweep rolls
  and deactivates domains and misc; list paging / status / fixed query count; computed money incl. missing rate and
  `one_time`; `401` / Bearer / CSRF `403`. Part 2: stats incl. `not_converted`. Existing servers tests stay green
  untouched — the guard for the shared-code refactor.
- vitest: domain-name / NS check matching the core cases, suffix display, form ↔ request mapping for both types (no
  promo / flash / initial fields sent, null provider), shared 422 mapping. Part 2: generic search / sort / tab counts /
  prefs per type; the servers list tests unchanged.
- Playwright: the matrix gains `/domains/new`, `/domains/<id>`, `/domains/<id>/edit`, `/services/new`,
  `/services/<id>`, `/services/<id>/edit` for items seeded through the API with long values (253-char domain name,
  long NS names, IPv6, long notes). Flows per type: create with picker create-in-place (registrar / provider and a
  label), IPs and notes → detail; edit; delete; a `422` inline (duplicate domain name from the core, not mocked);
  "Expires" label on domains; misc with "No provider"; form at 320 px. Existing servers e2e unchanged and green.
  Part 2: the servers Part 2 list checks run for each type (tabs, search, sort, chooser, resize, reload, Reset, stat
  row, cards below `md`). Each CI job stays within 5 min (decision 15).

## Boundaries

- **Always**: one transaction per save; integer money end to end; catalog references through the usage registry;
  shared helpers instead of per-type copies.
- **Ask first**: any new dependency (e.g. IDNA); server-side search or sort; a field not listed here; a change to
  servers behaviour.
- **Never**: a polymorphic owner column; Promo / Flash / Keep / initial price on these types; a second expiry column;
  rendering notes as HTML.

## Success Criteria

1. (Part 1) A domain and a misc service with every field, labels, IPs and notes are each created in one form submit
   and shown on their detail page; editing replaces labels and IPs exactly.
2. (Part 1) A missing registrar / provider or label is created from the picker without leaving the form; a misc
   service saves with "No provider".
3. (Part 1) Invalid input returns `422` with field keys and nothing is written; a duplicate domain name (any case) is
   refused at `fields.name`; the form shows each message at its field.
4. (Part 1) The domain expiry is the one due date, labelled "Expires", and the due sweep rolls or deactivates domains
   and misc services per auto-renew.
5. (Part 1) Detail pages show monthly / yearly cost and discount computed by the core.
6. (Part 1) A provider or label used by a domain or misc service can't be deleted (`409`); deleting a domain or misc
   service removes its labels and IPs.
7. (Part 1) Servers behave exactly as before: all existing servers Rust, vitest and e2e tests pass unchanged.
8. (Part 2) Search, sort, status tabs, column choice and widths work for domains and misc and survive a reload, each
   under its own storage key; servers list unchanged.
9. (Part 2) The domains and misc stat rows show Total · Active · Monthly · Yearly.
10. (Both) Matrix (widths × modes × browsers, axe, touch targets, no overflow) green incl. the new routes; CI green
    with every e2e job within 5 min.

Part 1 criteria → passing tests (Rust in `crates/hostledger-core/tests/`, Playwright in `dashboard/e2e/`):

1. `services_repo.rs` `domain_round_trip_and_exact_replacement`, `misc_round_trip_and_no_provider`;
   `services_api.rs` `domain_create_read_replace_delete`, `misc_create_read_replace_delete`; `domains.spec.ts`
   "creates a domain with every section in one request…", "edit shows the stored values and replaces labels and IPs";
   `misc.spec.ts` "creates a service with a provider and a label created in place, in one request".
2. `misc.spec.ts` "creates a service with a provider and a label created in place…" (the Providers picker the
   registrar field shares), "edit switches the provider to \"No provider\"…"; `domains.spec.ts` "creates a domain with
   every section…" (label created in place); `dashboard/src/catalogs/picker-none.test.ts`.
3. `services_api.rs` `invalid_requests_are_field_errors_and_write_nothing`; `services_repo.rs`
   `unknown_ids_are_field_errors_and_roll_back`, `duplicate_domain_name_in_any_case_is_a_field_error`,
   `a_unique_violation_after_the_check_is_a_field_error`; `domains.spec.ts` "in another case gets the core's 422 under
   Name, with focus"; `misc.spec.ts` "gets the core's 422 under Name, with focus";
   `dashboard/src/components/service/form.test.ts` `formErrors`.
4. `services_repo.rs` `due_sweep_rolls_and_deactivates_domains_and_misc`; `domains.spec.ts` "the domains page links to
   the form: Expires, Annual…".
5. `services_api.rs` `computed_money_uses_the_stored_rates`; `domains.spec.ts` and `misc.spec.ts` "shows every saved
   field and the computed money".
6. `services_repo.rs` `delete_cascades_and_usage_counts_every_service_type` (in use across all three types, cascade);
   `catalogs.rs` `entries_in_use_cannot_be_deleted` (in use → `409`).
7. `servers_*.rs`, `servers.spec.ts`, `servers-list.spec.ts` and the servers vitest files unchanged since 0.6.0 and
   green in CI.
10. `matrix.spec.ts` with the six new routes (seeded domain and misc service), green in CI run 50346200362 on 1791ed6;
    slowest e2e step 3m35s of the 5 min budget.

Part 2 criteria → passing tests (`service-lists.spec.ts` runs each test for `/domains` and `/services`):

8. `service-lists.spec.ts` "each tab shows its rows and count, the counts follow the search…", "search is
   case-insensitive over the search fields…", "a scalar header click sorts asc then desc with aria-sort…", "tab,
   search and sort survive a reload…", "the column chooser lists every column in the fixed order… the choice survives a
   reload", "Reset restores the default columns and widths, and survives a reload", "a pointer drag widens a column,
   and the width survives a reload"; `src/domains/list.test.ts` "lives under its own key, apart from the servers
   list", `src/misc/list.test.ts` "lives under its own key, apart from the servers and domains lists"; servers list
   unchanged: `servers-list.spec.ts` and the servers vitest files have no diff since 0.7.0 and are green in CI.
9. `services_api.rs` `stats_of_an_empty_inventory_are_zero`, `stats_count_and_sum_active_recurring_services`,
   `stats_is_not_an_id_and_needs_auth`; `service-lists.spec.ts` "the stat row shows Total, Active, Monthly and Yearly
   as GET … has them", "the not-converted note sits under Monthly and Yearly only…".
10. `matrix.spec.ts` "/domains, every column on, …" and "/services, every column on, …" (light + dark, no overflow at
    any width, axe clean at 360 and 1440); green in CI run 50726825968 on cb39a3d, 4 jobs × eighths, slowest e2e step
    3m47s of the 5 min budget.

## Out of Scope (Deferred)

- For `data-transfer` (import from the previous database): domain name = previous name and extension joined with a
  dot (no dot doubled), then lower-cased and validated; previous NS1–NS3 copied; previous rows without a provider need
  a rule there, since the registrar is required here (e.g. an "Unknown" provider); misc rows import without a
  provider; prices from the previous pricing table; `auto_renew` on; previous `was_promo` on these types dropped (no
  Promo here); a duplicate domain name is reported, not merged.
- DNS records and IP whois (→ `extras`); WHOIS-based expiry lookup; IDNA / punycode conversion; public-suffix-list
  suffixes; export (→ `data-transfer`); syncing list preferences to the server (→ `settings`); bulk actions;
  unsaved-changes prompt; price history.

## Open Questions

None blocking.
