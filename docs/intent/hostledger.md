# Intent: hostledger

Status: confirmed 2026-12-08

## Outcome

Build hostledger: a self-hosted inventory of hosting services with a Rust backend and a React frontend.
The full feature set is listed module by module in [the capability map](../spec/capability-map.md);
it includes Flash and original price / discount tracking.

## Stack

- Backend: Rust, axum, sqlx
- Database: SQLite **and** PostgreSQL from the same binary, selected at runtime by `DATABASE_URL`
- Frontend: TanStack Start, React, TanStack Query, Zustand, Zod,
  coss ui (on `@base-ui/react`), Tailwind CSS v4, class-variance-authority, `cn` (clsx + tailwind-merge)

## User

The owner, tracking a personal inventory of hosting services and comparing how much each deal saves.

## Requirements

1. **Features**: everything in the capability map, with the `/api` JSON contract defined in the module specs.
2. **Config**: environment variables / `.env` only.
   - `DATABASE_URL` picks the backend (`sqlite://...` or `postgres://...`).
   - PG credentials either inside the URL or via `HOSTLEDGER_DB_USER` / `HOSTLEDGER_DB_PASSWORD`.
   - New `HOSTLEDGER_ADMIN_EMAIL`; like `HOSTLEDGER_ADMIN_PASSWORD`, applied only when the first admin is created.
     A password changed later in Settings wins; env never overwrites it.
3. **Data**:
   - `import` command reads the owner's previous SQLite inventory database into either backend;
     benchmark data is skipped; its `was_promo` flag maps to Promo.
   - Moving data between SQLite and PG in the new version uses JSON export/restore; no dedicated migration tool.
4. **Flash** (flash sale): a checkbox right **after** Promo on every service type that has Promo.
   - Flash is a kind of Promo: checking Flash checks Promo; unchecking Promo unchecks Flash.
   - Backend enforces `flash -> promo`.
5. **Original price** (price before discount): amount + term + currency on every service type.
   - Converted to a common basis (exchange rate + annualized term) to show
     **discount ratio** (price / original) and **yearly savings**.
   - Shown on detail pages and as an optional list column.
6. **Initial price** (`initial_price`, first purchase price, to see whether the price went up):
   servers only.

## Success

After importing the owner's existing data, every capability-map feature works on SQLite
(PostgreSQL verified later, at cluster deployment), and Flash flags and discount ratios are visible.

## Out of scope

- Benchmark (YABS) ingest, history and comparison
- Price change history (multiple increases with dates) — deferred
- OpenBao or any secret-manager integration
- "Equivalent config" top-up calculations (e.g. per-GB disk adjustment); original price is entered by hand
- Dashboard total-savings aggregate
