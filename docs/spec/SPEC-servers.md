# Spec: servers — V1

Status: approved 2026-12-17; implemented 2026-12-18 (Part 1 in 0.5.0, Part 2 in 0.6.0)
Module: `servers` ([capability map](capability-map.md)); builds on [SPEC-catalogs](SPEC-catalogs.md) and
[SPEC-pricing](SPEC-pricing.md). Requirements 3–11, 13 and 14 in the [intent](../intent/hostledger.md).

## Objective

The first service type: the owner's servers, with specs, price, flags, labels, notes and IPs, edited in one form and
saved in one request. This module also builds the parts that catalogs and pricing handed over (owner decision
2026-12-15): the `CatalogPicker` and the price form components, tested through the server form, and the
label / note / IP storage that `services` reuses.

One spec, **two PRs and two releases** (owner decision 2026-12-17):
- **Part 1 (→ 0.5.0)**: tables, API, create/edit form, detail page, a simple list.
- **Part 2 (→ 0.6.0)**: the dense list (search, sort, status tabs, column choice, drag-resize, short hostnames) and the
  stat row.

## Decisions (owner, 2026-12-17)

1. **Money in the API is integer minor units**: `price_cents`, `original_price_cents`, `initial_price_cents`, and the
   computed `monthly_cents`, `yearly_cents` and savings. SPEC-foundation is corrected to match.
2. **Fields kept from the previous app**: hostname, provider, location, OS, plan, the pricing fields (incl. initial
   price and auto-renew), Promo + Flash, Keep (default on), active; plus specs (virtualization, CPU cores and model,
   RAM, several disks, bandwidth, port speed, network type), transferrable + owned-since, and show-on-public-page
   (default off, read later by `public-page`). Dropped: see Out of Scope.
3. **Notes** are one multi-line text per server, saved with the server.
4. **Labels and IPs** are edited in the create/edit form and saved in the same request and transaction.
5. **Provider, location and OS are required**; the picker still creates a missing entry in place.
6. **Delete** is a hard delete after a confirmation dialog; "inactive" is the way to keep a dropped server.
7. **Keep on an inactive server** is allowed and left alone (the sweep never changes Keep); only the stat uses
   active ∧ keep.
8. **Short hostnames**: the hostname up to its first dot; IP literals and names without a dot unchanged; a toggle in the list
   toolbar, starts off.
9. **Default columns** (Part 2): Hostname, Provider, Location, Price, Next due, Labels, flags; optional: Plan, OS,
   Virtualization, CPU, RAM, Disk, Bandwidth, Port, Network, IPs, Yearly, Discount, Initial price, Owned since,
   Transferrable.
10. **Initial price = the price at creation**: the core copies `price_cents` / `currency` into
    `initial_price_cents` / `initial_currency` on create; the create form has no input for it. The edit form shows it
    (collapsed) so a wrong value can be corrected. Import sets it from the previous database.
11. **Flash ⇒ Promo is automatic**: the API stores `promo = true` whenever `flash = true`, never a `422`. In the form,
    checking Flash checks Promo and disables it while Flash is on; to turn Promo off, uncheck Flash first.
12. **Hostname is not unique** (re-used names after a migration are common).
13. **No Locations stat**: the stat row is Total · Active · Keep · Monthly · Yearly.

Part 2 decisions (owner, 2026-12-18):

14. **Sortable headers**: scalar columns only; Labels, IPs and flags do not sort.
15. **Tab counts follow the search**: each tab counts the rows it would show for the current search.
16. **Column chooser Reset** restores both the default visible columns and the default widths; short hostnames stay
    as they are.
17. **e2e budget** (5 min on CI): the e2e run is sharded into two parallel CI jobs (the doubled setup minutes are
    accepted); no check is narrowed or dropped to fit.

## Data (migration `0005_servers`, SQLite + PostgreSQL)

```
servers
  id PK, hostname TEXT NOT NULL, plan TEXT NULL,
  provider_id → providers NOT NULL, location_id → locations NOT NULL, os_id → os NOT NULL  -- no ON DELETE: guard
  virt TEXT NOT NULL DEFAULT 'kvm', cpu_cores INTEGER NULL, cpu_model TEXT NULL,
  ram_mb BIGINT NULL, bandwidth_mb BIGINT NULL (NULL = unlimited), port_speed_mbps INTEGER NULL,
  network_type TEXT NULL,
  <pricing columns: price_cents … auto_renew, original_*, initial_price_cents, initial_currency>
  promo, flash, keep, active, transferrable, show_public   -- INTEGER 0/1 on SQLite, BOOLEAN on PG
  owned_since TEXT NULL ('YYYY-MM-DD'), notes TEXT NOT NULL DEFAULT '',
  created_at BIGINT, updated_at BIGINT,
  CHECK (flash = 0 OR promo = 1)            -- PG: CHECK (NOT flash OR promo)
server_disks   id PK, server_id → servers ON DELETE CASCADE, size_mb BIGINT NOT NULL, media TEXT NOT NULL
server_labels  server_id → servers ON DELETE CASCADE, label_id → labels (no cascade), PK (server_id, label_id)
server_ips     id PK, server_id → servers ON DELETE CASCADE, address TEXT NOT NULL, UNIQUE (server_id, address)
indexes: servers(provider_id), (location_id), (os_id); server_labels(label_id); server_ips(address)
```

- Defaults: `active` 1, `keep` 1, `auto_renew` 0, all other flags 0.
- **Sizes are whole MB, 1024-based** (1 GB = 1024 MB, 1 TB = 1024 GB) for RAM, disks and monthly bandwidth; port
  speed in Mbit/s (shown as Gbit/s from 1000, network units are 1000-based).
- `virt`: `kvm`, `openvz`, `dedicated`, `lxc`, `semi_dedicated`, `vmware`, `nat` (shown as KVM, OpenVZ, Dedicated,
  LXC, Semi-dedicated, VMware, NAT). `network_type`: `ipv4`, `ipv6`, `dual`, `ipv4_nat`, `ipv4_nat_ipv6` (shown as
  IPv4, IPv6, IPv4 + IPv6, IPv4 NAT, IPv4 NAT + IPv6). `media`: `ssd`, `hdd`, `nvme`.
- Disks and IPs keep the order they were sent in (ordered by id); labels are ordered by name, case-insensitively
  (owner decision 2026-12-18). An edit replaces each whole set.
- Registered: `catalogs::usage` gains `(providers, servers, provider_id)`, `(locations, servers, location_id)`,
  `(os, servers, os_id)`, `(labels, server_labels, label_id)`; `pricing::due::TABLES` gains `servers`.

**Label / note / IP storage — per-type tables, not one polymorphic table.** `services` adds `domain_labels`,
`domain_ips`, `misc_labels`, `misc_ips` with the same shape, and the code is shared: one `attach` module with
`replace_labels`, `replace_ips`, `load_labels`, `load_ips` taking a compile-time table descriptor (like
`catalogs::usage`). Reasons: every row has real foreign keys on both sides, so deleting a server cascades and a label
in use can't be deleted (the catalogs spirit); a polymorphic `(owner_type, owner_id)` pair can't be a foreign key and
leaves orphans; nullable per-type FK columns in one table need a CHECK that SQLite can't add by `ALTER TABLE` when
`services` arrives. The usage registry stays one row per table. Notes need no table: a column per service table.
IP whois (`extras`) is keyed by address, so it is shared across owners without touching these tables.

## Validation (422 `fields.*`; keys are the request field names)

- `hostname`: trimmed, 1–255 characters, no control characters; not unique.
- `plan`, `cpu_model`: trimmed, ≤ 128 characters, empty → null. `notes`: ≤ 10 000 characters, kept as typed.
- `provider_id`, `location_id`, `os_id`: required (missing → `fields.provider_id` "required"), an existing entry
  (unknown → `fields.provider_id` "unknown provider", never a 500 from the foreign key).
- `virt`, `network_type`, `media`: the values above. `cpu_cores` 1–4096; `ram_mb`, `size_mb`, `bandwidth_mb`
  1–2⁴⁰; `port_speed_mbps` 1–1 000 000; at most 32 disks (`fields."disks.2.size_mb"`).
- Price fields through `pricing::Price` / `OriginalPrice` / `InitialPrice`. Their error keys are renamed to the API
  names (`price_cents`, `original_price_cents`, `initial_price_cents`; today `price`, `original_price`,
  `initial_price`); no endpoint exposes them yet, so this is not a contract change.
- `flash` true → `promo` stored true, whatever was sent (no error); the CHECK backs it up.
- `initial_price_cents` / `initial_currency` in a `POST` → `422` (`fields.initial_price_cents` "set from the price on
  create"); on create the core copies the price into them. `PUT` accepts them.
- `labels`: ≤ 64 existing label ids; duplicates collapsed; unknown → `fields.labels`.
- `ips`: ≤ 256 entries, each an IPv4 or IPv6 address parsed by Rust `std::net::IpAddr` (no prefix, port or zone),
  stored in canonical form (`2001:DB8:0::1` → `2001:db8::1`); a duplicate after canonicalising →
  `fields."ips.3"` "duplicate". The same address on two servers is allowed (NAT).
- `owned_since`: `YYYY-MM-DD` or null.

## HTTP API (session or Bearer; CSRF for cookie writes, per SPEC-auth)

| Route | Result | Part |
|---|---|---|
| `GET /api/servers?status=&limit=&offset=` | `200 {"items":[server…],"total":n}`; `status` = `all` (default), `active`, `inactive`; `limit` 1–1000 (default 100); ordered by lower-case hostname, then id; bad parameter → `422` | 1 |
| `GET /api/servers/{id}` | `200` server; unknown → `404` | 1 |
| `POST /api/servers` | `201` server; `422` | 1 |
| `PUT /api/servers/{id}` | full replacement (the form sends everything), `200` server; `422`; `404` | 1 |
| `DELETE /api/servers/{id}` | `204`; disks, labels and IPs go with it; `404` | 1 |
| `GET /api/servers/stats` | `200 {"total","active","keep","monthly_cents","yearly_cents","currency","not_converted"}` | 2 |

Server JSON (request: the stored fields; response: all of them):

```
{"id","hostname","plan","provider":{"id","name"}|null,"location":…,"os":…,          ← request sends *_id
 "virt","cpu_cores","cpu_model","ram_mb","disks":[{"size_mb","media"}],"bandwidth_mb","port_speed_mbps","network_type",
 "price_cents","currency","term","next_due_date","auto_renew",
 "original_price_cents","original_currency","original_term","initial_price_cents","initial_currency",
 "promo","flash","keep","active","transferrable","owned_since","show_public",
 "labels":[{"id","name"}],"ips":["203.0.113.4","2001:db8::1"],"notes",               ← request sends label ids
 "created_at","updated_at",
 "display_currency":"USD","monthly_cents","yearly_cents",                              ← computed, read-only
 "discount":{"ratio_bp","off_percent","savings_cents","savings":"yearly"|"one_time"}|null,
 "initial_change_bp"}
```

- Computed values come from the pricing library with the stored rates; `monthly_cents` / `yearly_cents` are null for
  `one_time` or a missing rate. The list loads labels, IPs and disks for the whole page in one query each (no N+1).
- Create and update run in one transaction: server row, then disks, labels and IPs replaced. Any failure leaves
  nothing half-written.
- Stats: `total` all servers; `active`; `keep` = active ∧ keep;
  `monthly_cents` / `yearly_cents` = sums over active recurring servers in the display currency; `not_converted` =
  active recurring servers left out for a missing rate.

## Dashboard

- **Routes**: `/servers` (list), `/servers/new`, `/servers/$id`, `/servers/$id/edit`. The nav entry stays `/servers`
  and is active on the sub-pages. Unknown id → the not-found page.
- **Form** (create and edit, one component), sections in this order; two columns ≥ `lg`, one column below, labels
  above inputs, correct `inputmode`/`type`:
  1. *Server*: Hostname, Plan, Provider, Location, OS (`CatalogPicker`, single), Virtualization.
  2. *Specs*: CPU cores, CPU model, RAM (number + MB/GB/TB), Disks (rows of size + unit + media, add / remove),
     Bandwidth (number + unit; empty shows "Unlimited"), Port speed (Mbit/s), Network type.
  3. *Price*: `PriceField`, `AutoRenewSwitch` (hidden for `one_time`), next due date, `OriginalPriceField`
     (collapsed until used, all or none), initial price (edit form only, collapsed).
  4. *Status*: Active, Keep, Promo, **Flash right after Promo**, Transferrable, Owned since, Show on public page.
     Checking Flash checks Promo and disables Promo while Flash is on; unchecking Flash enables it again.
  5. *Labels* (`CatalogPicker`, multi), *IPs* (an input with Add; entries as removable chips; same rules as the API,
     checked on Add), *Notes* (textarea).
  Save and Cancel at the end. A `422` puts each message under its field and focuses the first one; other errors show
  an alert above the buttons. Save → detail page.
- **`CatalogPicker`** behaviour is SPEC-catalogs' (type to filter, `Create "<typed>"` as the last option unless an
  entry has exactly the typed name, keyboard-operable, 44 px targets, full-height sheet on phones). **Price components** behaviour is
  SPEC-pricing's (`PriceField`, `AutoRenewSwitch`, `OriginalPriceField`, `formatMoney`, `DiscountBadge`).
- **Detail page**: hostname as the heading (wraps), flag badges (Inactive, Promo, Flash, Keep), then cards: Server,
  Specs, Price (native price; monthly / yearly in the display currency or "not converted"; `DiscountBadge` with
  savings; initial-price change "+12 % since purchase"), Labels, IPs, Notes (line breaks kept, text not HTML).
  Edit and Delete buttons; Delete asks in an Alert Dialog and returns to the list.
- **Part 1 list**: "New server" button; a table ≥ `md` (Hostname, Provider, Location, Price, Next due, flags) and
  cards below `md`; inactive rows marked; each row links to its detail page. Loads with `limit=1000`
  (`shortcut: one request, no paging UI; page when anyone has more than 1000 servers`).
- **Part 2 list**:
  - Status tabs All · Active · Inactive with counts that follow the search (default Active); search box
    (case-insensitive substring over hostname, plan, provider, location, OS, labels, IPs); sort by clicking the header
    of a scalar column (asc → desc; nulls last; price sorts by `monthly_cents`, `one_time` and not converted last;
    Labels, IPs and flags do not sort). Tab, search and sort live in the URL
    (`?status=&q=&sort=&dir=`), so reload and back keep them. Filtering and sorting run in the browser on the loaded
    list.
  - Column chooser (Menu with checkboxes, fixed order, "Reset" restores the default columns and widths);
    drag-resize on header edges (pointer, plus arrow keys on a focusable handle; double-click resets; min 48 px). Columns render at their stored widths,
    scaled down together when they don't fit the container but never below 48 px; when they still don't fit, the
    table scrolls sideways inside its own frame (a focusable, named region), and the page never does (2026-12-18).
    Cells truncate with an ellipsis, the full value is on the detail page. Widths go in through React
    `style` props (CSSOM, CSP unchanged).
  - Short hostnames toggle in the toolbar, starts off.
  - Choices persist per browser in `localStorage` `hostledger:servers-list` (zustand `persist`, Zod-checked; garbage
    → defaults). Below `md` the cards stay fixed; columns and widths apply to the table only.
  - **Stat row** above the list: Total · Active · Keep · Monthly · Yearly from `/api/servers/stats`;
    two per row on phones, three ≥ `md`, five ≥ `lg`; "n not converted" under Monthly/Yearly when > 0.
- Strings in `src/strings.ts`; any coss ui component copied in (Combobox, Select, Textarea, Checkbox, Menu, Tabs,
  Alert Dialog) is checked for inline `<style>`.

## Testing Strategy

- Rust (temp SQLite per test; PG variants compiled): create / read / update / delete with every field; each
  validation rule; transaction rollback (bad IP → no server row, edit with a bad label → old labels kept); `POST`
  with flash and without promo → `201` with promo true; `POST` with an initial price → `422`, without one → initial =
  price; `PUT` corrects the initial price; missing provider / location / OS → `422` "required"; IP canonical form and duplicates; catalog `used` counts and the `409` guard for a provider and
  a label in use; delete cascades disks / labels / IPs; due sweep rolls and deactivates a server; list paging and
  status; computed money with seeded rates (incl. missing rate and `one_time`); stats incl. keep = active ∧ keep;
  signed-out `401`, Bearer allowed, cookie write without CSRF `403`; the list issues a fixed number of queries.
- vitest: `formatMoney`, amount parsing, original-price all-or-none, size units (MB/GB/TB ↔ MB), IP check, the
  Flash/Promo coupling, Part 2: short hostname, search filter, sort comparator (scalar columns only), tab
  counts under a search, list preferences load.
- Playwright: the matrix gains `/servers/new`, `/servers/<id>` and `/servers/<id>/edit` for a server seeded through
  the API with long values (253-char hostname, IPv6 addresses, long notes). Flows: create with picker create-in-place
  for provider and a label, IPs and notes → detail shows them; edit; delete; a `422` shown inline; Flash checks Promo
  and Promo is disabled until Flash is unchecked; no initial-price input on create, shown on edit; the form at 320 px. Part 2: tabs (counts follow the search), search, sort, column chooser
  and resize survive a reload; Reset restores columns and widths; short hostnames, stat row values, cards below `md`.
  The suite stays within 5 min on CI by running as two parallel shards; no check is dropped to fit.

## Boundaries

- **Always**: one transaction per save; integer money end to end; catalog references through the usage registry.
- **Ask first**: any new dependency; server-side search or sort in the API; a field not listed here.
- **Never**: a polymorphic owner column; deleting a catalog entry in use; floats for sizes or money; rendering notes
  as HTML.

## Success Criteria

1. (Part 1) A server with every field, labels, IPs and notes is created in one form submit and shown on its detail
   page; editing replaces labels, IPs and disks exactly.
2. (Part 1) A missing provider, location, OS or label is created from the picker without leaving the form.
3. (Part 1) Checking Flash checks and disables Promo; the API stores Promo whenever Flash is set.
4. (Part 1) Invalid input returns `422` with field keys and nothing is written; the form shows each message at its
   field.
5. (Part 1) Detail shows monthly / yearly cost, discount and initial-price change computed by the core.
6. (Part 1) A provider or label used by a server can't be deleted (`409`); deleting a server removes its labels,
   IPs and disks.
7. (Part 1) The due sweep rolls or deactivates servers per auto-renew.
8. (Part 2) Search, sort, status tabs, column choice, widths and short hostnames work and survive a reload.
9. (Part 2) The stat row shows Total · Active · Keep · Monthly · Yearly, Keep = active ∧ keep.
10. (Both) Matrix (widths × modes × browsers, axe, touch targets, no overflow) green incl. the new routes; CI green.

## Out of Scope (Deferred)

- Dropped fields of the previous app (import skips them): SSH port, NS1 / NS2, everything YABS / benchmark, notes on
  IPs, the uptime column.
- For `data-transfer` (import): previous notes of a server merged into `notes`, oldest first, separated by a blank
  line; `was_promo` → `promo`; numeric server types → `virt`; previous network types → the five values;
  `auto_renew` on; the previous initial term is dropped (the initial price has no term here); previous rows missing
  a provider, location or OS need a rule there, since all three are required here (e.g. an "Unknown" entry).
- IP whois (→ `extras`); the public list itself (→ `public-page`); export (→ `data-transfer`); syncing list
  preferences to the server (→ `settings`); column reordering; bulk actions; unsaved-changes prompt; price history.

## Open Questions

None blocking.
