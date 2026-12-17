# Spec: pricing — V1

Status: implemented 2026-12-17; approved 2026-12-15
Module: `pricing` ([capability map](capability-map.md)); builds on [SPEC-foundation](SPEC-foundation.md).
Requirements 5 (original price), 6 (initial price), 13 (auto-renew) and 14 (stored exchange rates) in the
[intent](../intent/hostledger.md).

## Objective

Everything about money that servers, domains and misc services share: the price fields every service carries,
exchange rates fetched and stored in the database, converting and annualizing amounts, the discount ratio and yearly
savings against an original price, and what happens when a due date passes (roll forward with auto-renew on,
deactivate with it off). No service table exists yet; this module ships the library, the rates, the API and the form
components that `servers` and `services` reuse.

## Tech Stack (new Rust dependencies, versions checked on crates.io 2026-12-15)

| Crate | Version | Use |
|---|---|---|
| reqwest | 0.13.5 | HTTPS client for the rate fetch (`rustls-no-provider`, no native-tls, no aws-lc; system roots through rustls-platform-verifier); `extras` reuses it for IP whois |
| rustls | 0.23 | selects the ring crypto provider for reqwest (reqwest 0.13 has no ring feature; aws-lc doesn't cross-compile to all 6 targets) — approved 2026-12-15 |
| time | 0.3.55 | calendar dates (`YYYY-MM-DD`), month arithmetic, today in UTC |

## Price fields (embedded in each service table by later modules)

| Field | Type | Notes |
|---|---|---|
| `price_cents` | BIGINT, ≥ 0 | money in minor units: hundredths for every currency, also JPY (one rule, no per-currency table) |
| `currency` | TEXT, ISO 4217 upper-case | any code known to the rate source; forms list USD, EUR, GBP, CAD, AUD, JPY, CNY first |
| `term` | TEXT | `monthly`, `quarterly`, `semiannual`, `annual`, `biennial`, `triennial`, `one_time` |
| `next_due_date` | TEXT `YYYY-MM-DD`, nullable | |
| `due_day` | INTEGER 1–31, nullable | billing day: the day of `next_due_date` when it was last set (`Price::new`, on every create and edit); NULL without a date; never changed by the sweep |
| `auto_renew` | INTEGER 0/1 (PG BOOLEAN) | default 0 for new items; import sets 1 |
| `original_price_cents`, `original_currency`, `original_term` | nullable, all or none | price before the discount |
| `initial_price_cents`, `initial_currency` | nullable, servers only | first purchase price |

Rust: `pricing::Price` / `pricing::OriginalPrice` with validation (`fields.*` for 422s) and a helper that renders the
column list and binds, so every service repository uses the same SQL fragment.

## Exchange rates

- Table `exchange_rates(currency TEXT PK, per_usd_e10 BIGINT NOT NULL, updated_at BIGINT NOT NULL)`: units of the
  currency per 1 USD × 10¹⁰ (fixed point, no floats); USD itself is 10¹⁰. Table `exchange_rates_meta` (single row,
  `id = 1`, inserted by the migration): `source_date`, `fetched_at`, `last_error_at`, `last_error` (short: no URL,
  no body).
- Source: `HOSTLEDGER_RATES_URL`, default `https://api.frankfurter.dev/v1/latest?base=USD` (European Central Bank
  rates, no key, no sign-up; about 30 currencies incl. all seven above). Must be `https` (`http` only to a loopback
  host, for tests), else startup fails naming the variable; credentials in it are redacted from logs. The request
  carries no user data, only a `User-Agent: hostledger-core/<version>`; redirects are not followed; the body is
  capped at 1 MiB. Empty value → never fetch (rates stay whatever is stored; conversions that need a missing rate
  return "no rate"). TLS: rustls with the ring provider, roots from the system store.
- Response read (strict): a JSON object with `date` (`YYYY-MM-DD`) and a non-empty `rates` object of
  `CODE → number` (3 letters A–Z, positive), plus `base` = `USD` if present. Each number's decimal text is converted
  to `per_usd_e10` exactly, rounded half up once. Any violation rejects the whole response without touching the
  table. On success every rate (and USD) is upserted in one transaction; currencies missing from the response keep
  their rows.
- Schedule: at startup when the stored rates are older than 24 h (or never fetched), then 24 h after the last success.
  A failure keeps the stored rates, records the error, and is retried after 1 h. Checked every 5 minutes against the
  wall clock, so a sleeping or suspended host catches up within 5 minutes of waking. 10 s timeout, 3 tries with about
  1 s and 3 s between them (server errors, `429` and network errors only). One fetch at a time per process; several
  replicas fetching the same day only rewrite identical rows.
- `POST /api/rates/refresh` (session + CSRF, or Bearer) answers `202` and fetches in the background; at most once
  per minute per process (`429` + `Retry-After` otherwise); `409 {"error":"rate fetching is disabled"}` when the
  URL is empty.

## Arithmetic (`pricing` library, all integer)

- **Annualize**: months per term 1/3/6/12/24/36; `yearly = price × 12 / months`, `monthly = price / months`, rounded
  half-up to the cent. `one_time` has no monthly/yearly cost (excluded from recurring totals, shown as-is).
- **Convert** between currencies through USD with the stored rates, in `i128`, rounded half-up once at the end.
  Missing rate → `None`; callers show the native amount and mark it "not converted".
- **Discount** (requirement 5): both prices converted to the display currency, annualized when both recur;
  `ratio = price / original` (e.g. 0.42 → shown as "58 % off") and `savings = original − price`, marked as yearly
  savings. Both `one_time` (a lifetime deal at $40 that was $100): the one-off amounts are compared as they are and
  the savings are marked as one-time. Mixed `one_time` vs recurring, or a missing rate → no ratio. Original price
  lower than the price → ratio > 1, savings negative, shown as such (it was a price increase).
- **Initial price** (servers): same comparison of the current price against `initial_*` ("+12 % since purchase").
- **Display currency**: `USD` until the `settings` module adds the setting.

## Due dates (requirement 13)

`pricing::due::sweep(db, table, today)` for each registered service table (registry like `catalogs::usage`, empty
here), run at startup and daily at 00:10 UTC (checked every 5 minutes against the wall clock, so a sleeping or
suspended host catches up within 5 minutes of waking):
- `auto_renew = 1`, recurring term, `next_due_date < today` → move it forward by whole terms to the first date ≥ today.
  The billing day is kept: the new date is the stored date's year and month + n × months, on day
  `min(due_day, last day of that month)`, so Jan 31 → Feb 28 → Mar 31 → Apr 30 → May 31 even across separate
  sweeps. A NULL `due_day` falls back to the stored date's day. Only `next_due_date` is written; `due_day` never
  changes here.
- `auto_renew = 0`, `next_due_date < today` → set the service inactive (`active = 0`); the date stays.
- `one_time` and empty dates are never touched. One UPDATE per rule per table; idempotent; logs counts.
- "Today" is the UTC date (assumption, see Open Questions).

## HTTP API (session or Bearer)

| Route | Result |
|---|---|
| `GET /api/currencies` | `200 ["USD","EUR",…]`: the seven common codes first, then every other code with a stored rate |
| `GET /api/rates` | `200 {"base":"USD","enabled":true,"source_date","fetched_at","last_error_at","last_error","rates":{"EUR":"0.9213000000",…}}` (rates as decimal strings with 10 places, USD included; `enabled` is false when `HOSTLEDGER_RATES_URL` is empty) |
| `POST /api/rates/refresh` | `202 {"status":"started"}` fetch started; `429` + `Retry-After` within a minute of the last one; `409` when fetching is disabled |

Service endpoints (later modules) return, next to the native fields, `monthly_cents`, `yearly_cents` and the discount
values in the display currency, computed by this library on the server.

## Dashboard

- The form components move to `servers` (owner decision 2026-12-15), built and tested there with the server
  create/edit form: `PriceField` (amount `inputmode="decimal"`, currency select, term select), `AutoRenewSwitch`
  (hidden for `one_time`), `OriginalPriceField` (collapsed until used; all three parts or none), `formatMoney`
  (Intl.NumberFormat, en-US) and `DiscountBadge`. This behaviour stays the requirement.
- Only the Settings page's "Exchange rates" card stays here: source date, last fetch, last error if any, and a
  Refresh button. When `enabled` is false the card shows the disabled state on load, with Refresh disabled.
- Strings in `src/strings.ts`.

## Testing Strategy

- Rust unit: annualize every term, half-up rounding edges, conversion through USD (incl. JPY and a missing rate),
  discount ratio / savings incl. mixed terms and a price above the original, month clamping (Jan 31, Feb 29 in leap
  and non-leap years, Dec → Jan), sweep with a test table: roll by several terms, deactivate, untouched one-time.
- Rust integration with a local mock rate server (axum on a random port, `HOSTLEDGER_RATES_URL` pointing at it):
  success stores rates; bad JSON / timeout / 500 keep the old rates and record the error; refresh throttle; signed-out
  `401`. No test reaches the real internet.
- Moved to `servers` with the form components: vitest for `formatMoney`, amount parsing (`12.5`, `12,50` rejected
  or normalised — one rule, tested), the original-price all-or-none rule.
- Playwright: the Settings rates card in the matrix; refresh flow (disabled state from the e2e core, other answers
  mocked with `page.route`).

## Boundaries

- **Always**: integer money end to end; rounding only at the end of a calculation.
- **Ask first**: a different rate source as the default; any new dependency beyond the table.
- **Never**: floats for money; blocking a page load on the rate fetch; sending anything about the owner's data to the
  rate source.

## Success Criteria

1. Rates are fetched at startup and daily, stored, and survive a restart; a failed fetch keeps the last rates and the
   Settings card shows the date and the error.
2. Library results match the test tables for annualizing, converting, discount and savings.
3. With auto-renew on, a past due date moves to the next date ≥ today; off, the item becomes inactive.
4. Matrix and CI green.

## Out of Scope (Deferred)

- Choosing the display currency in the UI (→ `settings`); per-currency manual rate overrides
- Price history; "equivalent config" adjustments (intent: out of scope)
- Reminder emails or notifications before a due date

## Open Questions

1. ~~Which day is "today"~~ — approved 2026-12-15 with the proposed default: **UTC** (a due date in UTC+8 rolls or
   deactivates up to 8 h after local midnight). A `HOSTLEDGER_TIMEZONE` setting can be added later if wanted.
