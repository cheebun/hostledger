# Spec: catalogs — V1

Status: implemented 2026-12-17; approved 2026-12-15
Module: `catalogs` ([capability map](capability-map.md)); builds on [SPEC-auth](SPEC-auth.md) and
[SPEC-frontend-shell](SPEC-frontend-shell.md). Requirement 14 in the [intent](../intent/hostledger.md).

## Objective

Four name lists the owner picks from when describing a service: **Providers**, **Locations**, **OS** and **Labels**.
Each has its own page under a "Catalogs" sidebar group (decided 2026-12-15, as in the previous app), and a reusable
picker that creates a missing entry in place ("Create "Hetzner"") so a form is never left half-filled.

Servers / services (later modules) reference these entries; this module provides the tables, API, pages, the picker
and the delete guard they plug into.

## Data (migration `0003_catalogs`, SQLite + PostgreSQL)

```
providers | locations | os | labels
  id PK, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, created_at BIGINT
```

- `name` is stored as typed (trimmed); `name_key` is its lower-cased form, so "hetzner" and "Hetzner" are the same
  entry on both backends without dialect-specific collations.
- Names: 1–64 characters after trimming, no control characters.
- Four identical tables (not one table with a `kind` column), so later modules can use real foreign keys.

## HTTP API (session or Bearer; CSRF for cookie writes, per SPEC-auth)

`{kind}` is `providers`, `locations`, `os` or `labels`; anything else → `404`.

| Route | Result |
|---|---|
| `GET /api/catalogs` | `200 {"providers": n, "locations": n, "os": n, "labels": n}` — entry counts for the sidebar |
| `GET /api/catalogs/{kind}` | `200 [{"id","name","used"}]`, ordered by `name_key` |
| `POST /api/catalogs/{kind}` `{"name"}` | find-or-create: `201` new entry, `200` the existing one with the same `name_key` (so the picker and a race between two tabs both end on one entry) |
| `PATCH /api/catalogs/{kind}/{id}` `{"name"}` | `200` renamed; another entry already has that name → `422` `fields.name`; unknown id → `404` |
| `DELETE /api/catalogs/{kind}/{id}` | `204`; still used → `409 {"error":"in use","used":n}`; unknown id → `404` |

- `used` = number of services referencing the entry. Each later module registers its references in one place
  (`catalogs::usage`, a static list of `(kind, table, column)`); in this module the list is empty and `used` is 0.
  The delete guard runs the count and the delete in one transaction.

## Dashboard

- **Navigation** (`src/nav.ts` gains groups): the existing five entries, then a "Catalogs" group with Providers,
  Locations, OS, Labels, each with its count from `GET /api/catalogs`. Desktop sidebar and phone drawer show the same
  groups; the drawer scrolls when it is taller than the screen.
- **Catalog page** `/catalogs/$kind` (one route for all four): an add field at the top (Enter adds), the list with
  inline rename and a delete button. Delete asks for confirmation (coss ui Alert Dialog); an entry in use shows its
  count and its delete button is disabled with the reason as text, not only a tooltip.
- **Picker** (`src/components/catalog/CatalogPicker.tsx`, coss ui Combobox on Base UI): single-select for
  provider / location / OS, multi-select for labels; type to filter; the last option is `Create "<typed>"`,
  which calls `POST` and selects the result, unless an entry already has the trimmed typed name in any case (partial
  matches are listed above it; owner decision 2026-12-18). Keyboard-operable, 44 px targets, full-height sheet
  on phones. **Built and tested in `servers`** with its first real user, the server create/edit form (owner
  decision 2026-12-15); this behaviour stays the requirement. Reused by `services`.
- Strings in `src/strings.ts`; any coss ui component copied in is reviewed for inline `<style>` (CSP unchanged).

## Testing Strategy

- Rust (temp SQLite per test; PG variants compiled): CRUD per kind, case-insensitive find-or-create, rename
  collision, name validation (empty, 65 chars, control chars, trimming), unknown kind/id, delete guard with a test
  table registered in `usage`, signed-out `401`, Bearer allowed, cookie write without CSRF `403`.
- Playwright: the four catalog pages join the matrix automatically (routes come from `nav.ts`); add / rename /
  delete flow; drawer with the longer nav at 320 px (no overflow, scrolls). The picker's vitest and e2e move to
  `servers` (tested through the server form, no test-only page).

## Boundaries

- **Ask first**: any new dependency; a fifth catalog.
- **Never**: delete an entry that is in use; silently merge entries on rename.

## Success Criteria

1. Sidebar and drawer show the Catalogs group with live counts; each page adds, renames and deletes entries.
2. "hetzner" and "Hetzner" can't both exist; creating either returns the same entry.
3. ~~The picker creates a missing entry without leaving the page and selects it.~~ Moved to `servers`
   (owner decision 2026-12-15).
4. Deleting an in-use entry is refused (`409`) and the page says why.
5. Matrix (widths × modes × browsers, axe, touch targets) green including the new pages; CI green.

## Out of Scope (Deferred)

- Merging two entries into one; per-entry colours or icons; descriptions or URLs on providers
- Usage counts from servers / services (each of those modules registers its references)
- Import of the previous database's catalogs (→ `data-transfer`)

## Open Questions

None blocking.
