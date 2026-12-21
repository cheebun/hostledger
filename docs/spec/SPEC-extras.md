# Spec: extras — V1

Status: approved 2026-12-21 (owner decisions 1–3 + lead defaults)
Module: `extras` ([capability map](capability-map.md)): IP whois via ipwho.is and an IPv4 / IPv6 badge on the IPs
attached to every service. Builds on [SPEC-services](SPEC-services.md) (shared IP storage in `attach`),
[SPEC-servers](SPEC-servers.md) and [SPEC-pricing](SPEC-pricing.md) (the exchange-rate fetch is the model for an
outbound call). Intent requirement 12 keeps IP whois as wanted (owner review 2026-12-14); DNS records were removed
from the intent on 2026-12-21.

## Objective

For an IP attached to a server, domain or misc service, look up who announces it and where it is (country, region,
city, ASN, organisation, ISP) through ipwho.is, store the result, and show it next to the address on every detail
page, with an IPv4 / IPv6 badge. The lookup sends the address to a third party, so it runs only when the user clicks,
never for private or reserved addresses, and can be switched off.

One PR and one release. There is no Part 2: DNS records were its only content (owner decision 1).

## Owner decisions (2026-12-21)

1. **No DNS records.** Neither stored records nor live lookups; removed from the intent and the capability map.
2. **Whois on by default.** `HOSTLEDGER_WHOIS_URL` (default `https://ipwho.is`) works like `HOSTLEDGER_RATES_URL`:
   `https`, or `http` only to a loopback host (mock servers); empty → whois disabled (no button, `POST` refused, stored
   results still shown). Nothing is sent until someone clicks, so "on" alone sends nothing. An invalid value aborts
   startup naming the variable; the URL's password and query are never logged.
3. **From the previous app, only the IPv4 / IPv6 badge.** Its global IPs page and Notes page are not built (Out of
   Scope). The badge is written from this spec (lead default 15).

## Lead defaults (2026-12-21, owner may override)

4. **When lookups run: on demand only.** A "Look up" / "Refresh" button per IP on the detail pages; no lookup on save,
   no background job. Each lookup is a click, so the owner decides which address leaves the host and when.
   `shortcut: no bulk or scheduled lookup; add a "look up all missing" action if clicking per IP gets tedious.`
5. **What is sent: the address, nothing else.** `GET <base>/<address>?fields=success,message,country,country_code,
   region,city,connection.asn,connection.org,connection.isp` with `User-Agent: hostledger-core/<version>`, no cookies,
   no referrer, no redirects followed. No domain name, service name, label, note or price ever leaves the host. The
   IPs card names the source host ("Lookups are sent to ipwho.is") wherever the button shows.
6. **Which addresses: public addresses attached to a service.** The address must be stored in `server_ips`,
   `domain_ips` or `misc_ips` (so the API is not an open proxy to the source). Non-public addresses are never sent:
   IPv4 `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`,
   `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`, `240/4`; IPv6 `::/128`, `::1/128`, `::ffff:0:0/96` (judged by
   the embedded IPv4), `64:ff9b::/96`, `100::/64`, `2001:db8::/32`, `fc00::/7`, `fe80::/10`, `ff00::/8`. The card says
   "Private address" for these, with no button. The list is a constant table in the core with a unit test per range.
7. **Storage: one row per address, not per attachment.** New table `ip_whois` keyed by the canonical address (the form
   `*_ips.address` already stores). The same IP on two services shares one result and one lookup, and the result
   survives an edit (an edit replaces a service's IP rows, so data stored on them would be lost on every save). Rows
   whose address is no longer attached anywhere are deleted by the daily due sweep job.
8. **Caching and staleness: stored until refreshed.** No expiry and no automatic refresh. The card shows the lookup
   date; a result older than 90 days adds "may be out of date" (computed in the dashboard from `fetched_at`).
9. **Rate limits.** At most one upstream lookup per second for the whole process (as the previous app), and one at a
   time; a second click inside that second gets `429` with `Retry-After`, never a queue. The free endpoint allows
   1,000 requests per day per client IP; on its `429` the core stops calling it for the `Retry-After` it sent (1 hour
   when missing, capped at 24 hours), answering `429` locally meanwhile.
10. **Timeout, retry, fallback.** 5 s per try (connect and total); up to three tries, waiting 1 s then 2 s, only after
    a transport error or a 5xx. A 4xx, a `429`, a body over 64 KiB or a malformed body is not retried. On failure the
    stored result is kept, `last_error` / `last_error_at` are recorded, and the card shows "Last lookup failed <date>"
    above the old data. Error messages are fixed strings: never the URL, the body or the address.
11. **Strict parsing at the trust boundary.** The body must be a JSON object with boolean `success`. `success: false`
    with `message` "Reserved range" → the failure "reserved range"; any other `success: false` → "lookup failed".
    Strings are trimmed, control characters dropped, capped at 200 characters; empty → null. `country_code` must be two
    ASCII letters (stored upper-case) or is dropped; `connection.asn` must be a positive integer below 2³² or is
    dropped. Unknown fields are ignored.
12. **The shared outbound client.** The client builder (rustls with ring, user agent, timeouts, no redirects), the
    retry loop and the capped body read move from `pricing/rates.rs` into `src/outbound.rs`, used by both rates and
    whois. The rates tests run unedited and are the guard for the move.
13. **What the UI shows, and where.** Only the IPs card that the three detail pages share (`AttachCards`). Per address:
    the version badge, the address (monospace, wraps), then one line `JP · Tokyo, Tokyo · AS2516 KDDI` (country code,
    city and region when they differ, ASN and organisation, falling back to ISP), and "Looked up 2026-12-21". No whois
    in list columns, cards or search (out of scope).
14. **e2e upstream.** `e2e/start-core.mjs` starts a small loopback mock of the source and points
    `HOSTLEDGER_WHOIS_URL` at it, as the Rust tests do; no test touches the network.
15. **The IPv4 / IPv6 badge.** Shown before each address in the IPs card on the server, domain and misc detail pages:
    the existing `Badge` with the visible text **"IPv4"** or **"IPv6"**, the same neutral style for both, so the text
    and not a colour tells them apart; it is read in order with the address, needs no extra `aria-label`, and has no
    tooltip. The dashboard derives it from the stored canonical address (contains `:` → IPv6, so an IPv4-mapped
    `::ffff:192.0.2.1` shows IPv6, as stored); no API field. **Not in the lists' optional IPs column** (servers,
    domains and misc all have one): those cells are one line cut with an ellipsis, so badges would push the addresses
    out; the detail page has every address with its badge.

## Data (migration `0007_ip_whois`, SQLite + PostgreSQL)

```
ip_whois
  address       TEXT PRIMARY KEY,         -- canonical, as stored in server_ips / domain_ips / misc_ips
  country       TEXT NULL, country_code TEXT NULL, region TEXT NULL, city TEXT NULL,
  asn           BIGINT NULL,              -- 2516, shown as "AS2516"
  org           TEXT NULL, isp TEXT NULL,
  fetched_at    BIGINT NULL,              -- last success, unix seconds UTC
  last_error_at BIGINT NULL, last_error TEXT NULL
```

- No foreign key: an address belongs to any number of attachments across three tables. Orphans are pruned daily
  (lead default 7); the lookup checks attachment first.
- A success sets every data column and `fetched_at` and clears the error; a failure writes only `last_error*`, creating
  the row if needed (data columns null).

## HTTP API (session or Bearer; CSRF for cookie writes, per SPEC-auth)

| Route | Result |
|---|---|
| `GET /api/whois?addresses=a,b,…` | `200 {"enabled","source","items":[…]}`, one item per distinct requested address in request order; 1–256 addresses, each a valid IP (canonicalised); otherwise `422 fields.addresses` |
| `POST /api/whois/lookup` `{"address"}` | runs one lookup, `200` item (success, or the failure recorded with the old data kept); `422 fields.address` "not a valid IP address" / "not a public address" / "not attached to any service"; `409 {"error":"IP lookups are disabled"}`; `429 {"error":"too many lookups"}` with `Retry-After` (throttle, busy or source cooldown) |

```
item: {"address","public",                         ← public: false → never sent; data fields stay null
       "country","country_code","region","city","asn","org","isp",
       "fetched_at","last_error_at","last_error"}
enabled: bool; source: the source's host name ("ipwho.is"), or null when disabled
```

- `GET` reads one query whatever the number of addresses; it never calls the source.
- Messages in `last_error`: "request timed out", "connection failed", "request failed", "HTTP <status>", "response too
  large", "invalid response", "reserved range", "lookup failed".

## Dashboard

- `AttachCards`' IPs card (servers, domains, misc detail pages) loads `GET /api/whois` for the item's IPs (key
  `['whois', …addresses]`; no request when there are none).
- Per address: the IPv4 / IPv6 badge (lead default 15); the address; the whois line or "Not looked up yet" / "Private
  address"; the date line ("Looked up …", "may be out of date" past 90 days, "Last lookup failed …" when
  `last_error_at` is newer than `fetched_at`). A "Look up" / "Refresh" button (≥ 44 × 44 px, accessible name with the
  address) while `enabled` and `public`; pending state while it runs; a `429` shows "Try again in n s" inline. The
  source note sits under the list while the button shows. The badge shows even when whois is disabled.
- Strings in `src/strings.ts`; Zod schemas for both responses; no new component library part expected.

## Tech Stack

No new dependency: `reqwest` 0.13 (`rustls-no-provider`), `rustls` 0.23 (ring), `url` 2, `serde_json` 1 and
`std::net` are already in the core (SPEC-foundation, SPEC-pricing); the dashboard uses its existing `Badge`.

Source facts (ipwhois.io documentation, read 2026-12-21, <https://ipwhois.io/documentation>): the free endpoint
`ipwho.is` serves HTTPS, allows commercial use and 1,000 requests per day per client IP; over the limit it answers
`429` with `Retry-After`; reserved ranges answer `200 {"success":false,"message":"Reserved range"}`; `fields=` limits
the response, nested keys with dots.

## Commands

As SPEC-foundation (`make test`, `make lint`, `pnpm --dir dashboard typecheck|test|build|e2e`). Manual check:
`HOSTLEDGER_WHOIS_URL=http://127.0.0.1:<port> make run` against a local mock, then `curl` the two routes.

## Project Structure

```
crates/hostledger-core/src/outbound.rs        client builder, retry with backoff, capped body (from pricing/rates.rs)
crates/hostledger-core/src/extras/mod.rs      module root
crates/hostledger-core/src/extras/whois.rs    address classification, request URL, response parsing, Lookup (throttle,
                                              single flight, cooldown)
crates/hostledger-core/src/extras/repo.rs     ip_whois reads / writes, attachment check, orphan prune
crates/hostledger-core/src/extras/handlers.rs /api/whois routes
crates/hostledger-core/migrations/{sqlite,postgres}/0007_ip_whois.sql
crates/hostledger-core/tests/extras_*.rs      repo, lookup against a mock source, API
dashboard/src/whois/{schemas,api,format}.ts   Zod schemas, query + mutation, line / date / IP-version formatting
dashboard/src/components/service/IpWhois.tsx  one address row in the IPs card
dashboard/e2e/whois.spec.ts                   flows on the three detail pages
```

## Code Style

As SPEC-foundation: thin handlers, `AppError` envelope, no `unwrap()` / `expect()` outside tests, fixed error strings,
integer time (unix seconds). Table names spliced into SQL stay compile-time constants (`attach` descriptors).

## Testing Strategy

- Rust (temp SQLite per test; PG variants compiled; no network: a local axum mock source on an ephemeral port, as
  `tests/rates.rs`): classification per range incl. mapped IPv6; URL building (IPv6 in the path, `fields` query);
  parsing (success, reserved, other failure, bad JSON, non-object, overlong / control-character strings, bad
  `country_code`, ASN 0 / negative / ≥ 2³² / string); retries (5xx then success; transport error; 4xx and malformed
  not retried; body cap); `429` cooldown with and without `Retry-After`; throttle and busy → `429`; failure keeps the
  old data; one row shared by two services; edit of a service keeps the row; prune removes only orphans; routes
  (`422` cases, not attached, private, disabled `409`, signed out `401`, Bearer, CSRF `403`, `GET` makes no upstream
  call and issues one query). `outbound` move: `tests/rates.rs` and the rates unit tests unedited.
- vitest: schemas (reject fractional `asn`, unknown `public`), the line format (missing parts, ISP fallback, region
  equal to city), dates (90-day staleness, failure newer than success), IP version (IPv4, IPv6, IPv4-mapped IPv6).
- Playwright (mock source): on a server, a domain and a misc detail page: each address shows its "IPv4" / "IPv6"
  badge as text; look up → line shown and survives a reload; a failing address keeps the old line and shows the
  failure; a private address has no button; a fast second click shows the retry hint. The matrix's detail routes get
  seeded, looked-up IPs (IPv6, 200-character organisation) at every width, light and dark, no overflow, axe clean.

## Boundaries

- **Always**: a click per lookup; the attachment and public checks before any call; timeout, retry and fallback on
  every outbound call; fixed error strings; both migration dirs in lockstep.
- **Ask first**: any new dependency; any automatic or bulk lookup; sending anything but the address; a second whois
  source; the badge anywhere besides the detail-page IPs card.
- **Never**: a test that reaches the network; logging the URL query, password or the response body; looking up
  private or reserved addresses; storing coordinates; DNS records (owner decision 1).

## Success Criteria

1. Clicking "Look up" on an IP of a server, a domain and a misc service stores and shows country, region, city, ASN
   and organisation; the same address on two services shows one shared result.
2. No request leaves the host without a click; private / reserved and unattached addresses are refused before any
   call; with `HOSTLEDGER_WHOIS_URL` empty there is no button and `POST` answers `409`.
3. A timeout, 5xx after the retries, `429` or a malformed body keeps the stored data and shows the failure; after a
   source `429` no request goes out until the cooldown ends.
4. More than one lookup per second, or two at once, answers `429` with `Retry-After`.
5. Editing a service keeps the whois data of addresses that stay; orphaned rows are pruned by the daily job.
6. Every address in the IPs card of the three detail pages shows an "IPv4" or "IPv6" text badge, whois on or off.
7. Matrix (widths × modes × browsers, axe, touch targets, no overflow) green incl. looked-up IPs; CI green with every
   e2e job within 5 min.

## Out of Scope (Deferred)

- Owner decisions 2026-12-21 (the previous app had these): **DNS records** (stored or looked up), the global **IPs
  page** and the global **Notes page**.
- Automatic, scheduled or bulk lookups; whois or the version badge in list columns, cards or search; reverse DNS;
  WHOIS for domains (expiry lookup, already deferred in SPEC-services); coordinates or maps; a second source or
  failover.
- For `data-transfer`: the previous database's per-IP whois columns (country, region, city, org, isp, asn, fetched
  date) map into `ip_whois` by canonical address, newest fetched date winning; its DNS records are skipped and
  reported as a count.
- For `api`: whois fields in the stable public contract follow this spec's shapes.

## Open Questions

None blocking.
