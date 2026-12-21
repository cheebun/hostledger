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
     benchmark data and seedbox / shared / reseller hosting rows are skipped (reported as counts);
     its `was_promo` flag maps to Promo.
   - Moving data between SQLite and PG in the new version uses JSON export/restore; no dedicated migration tool.
4. **Flash** (flash sale): a checkbox right **after** Promo on every service type that has Promo.
   - Flash is a kind of Promo (changed 2026-12-17): checking Flash checks Promo and disables it while Flash is on;
     to turn Promo off, uncheck Flash first.
   - Backend enforces `flash -> promo` by storing Promo whenever Flash is set (no error).
5. **Original price** (price before discount): amount + term + currency on every service type.
   - Converted to a common basis (exchange rate + annualized term) to show
     **discount ratio** (price / original) and **yearly savings**.
   - Shown on detail pages and as an optional list column.
6. **Initial price** (`initial_price`, first purchase price, to see whether the price went up):
   servers only.

7. **Mobile and responsive** (added 2026-12-08): every page works on phones, tablets and desktops.
   No content ever overflows the viewport horizontally; layouts adapt instead of shrinking or clipping.

8. **Keep** (added 2026-12-08): servers have a Keep flag (you intend to renew; new servers default to on).
   The servers page stat row shows Total · Active · **Keep** · Monthly · Yearly (Locations dropped, changed 2026-12-17), where
   Keep = servers that are Active **and** marked Keep. Active − Keep is how many you plan to drop.

9. **Labels, Notes, IPs in the form** (added 2026-12-08): the create and edit pages of every service type
   include Labels (pick from the labels catalog), Notes and IPs, saved together with the item —
   no need to create first and attach them afterwards on the detail page.

10. **Service types** (decided 2026-12-08): servers, domains and misc services only.
    Seedboxes, shared hosting and reseller hosting are removed.

11. **Plan on servers** (added 2026-12-08): an optional text field in the create/edit form and on
    the detail page — the provider's product name (e.g. "CX22", "RS 2000 G12"). Searchable and available
    as an optional list column. The CPU model stays in the existing CPU field; no separate field.

12. **Monitoring** (decided 2026-12-14): Prometheus monitors hostledger's own health through a `/metrics`
    scrape endpoint (requests, latency, errors, database health, version). Kept as wanted (same day):
    the public server page, the `/api` for scripts with named API tokens, and IP whois.

13. **Auto-renew** (decided 2026-12-15): every recurring price has an Auto-renew switch (new items: off;
    imported items: on, matching the previous app). Auto-renew on → a past due date rolls forward by the
    billing term. Auto-renew off → once the due date has passed, the item is set inactive automatically.

14. **Catalogs** (decided 2026-12-15): providers, locations, OS and labels, each managed on its own page
    under a "Catalogs" group in the sidebar (as in the previous app). Forms create a missing entry from
    the dropdown itself ("Create …"), without leaving the form. Exchange rates are fetched automatically
    and stored in the database; the last good rates stay in use when a fetch fails.

## Success

After importing the owner's existing data, every capability-map feature works on SQLite
(PostgreSQL verified later, at cluster deployment), and Flash flags and discount ratios are visible.

## Out of scope

- Benchmark (YABS) ingest, history and comparison
- Seedboxes, shared hosting and reseller hosting (pages, API, stats, import)
- An "About & licensing" section in Settings, and License / Third-party notices / Source links on the
  login page (removed 2026-12-08); licence and notices ship as files with the source, images and Releases only
- Price change history (multiple increases with dates) — deferred
- OpenBao or any secret-manager integration
- "Equivalent config" top-up calculations (e.g. per-GB disk adjustment); original price is entered by hand
- Dashboard total-savings aggregate
- VPS metrics from Prometheus on the server detail page, and the ping tool (removed 2026-12-14)
- fail2ban integration (not requested, removed 2026-12-14)
- DNS records, stored or looked up (removed by the owner 2026-12-21; `extras` is IP whois with an IPv4 / IPv6 badge)
