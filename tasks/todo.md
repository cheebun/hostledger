# Tasks: extras (IP whois + IPv4 / IPv6 badge)

Spec: [SPEC-extras](../docs/spec/SPEC-extras.md) · Plan: [tasks/plan.md](plan.md)

Definition of done for every task: `make test && make lint` green (clippy `-D warnings`, fmt); for dashboard tasks
also `pnpm --dir dashboard typecheck`, `test`, `build`, `e2e`, with the full e2e time recorded (local, and the slowest
CI job's e2e step once pushed; budget 5 min per CI job; ≈ 4.5 min triggers Task E before the next task). Tests written
first for every behaviour. No `unwrap()`/`expect()` outside tests; PG code paths compile; both migration dirs in
lockstep; no commit mixes `crates/` and `dashboard/`; root-level changes (CI workflow) in their own commit; no new
dependency; strings in `src/strings.ts`; **no test reaches the network** (mock sources only).

---

## Task 1: shared outbound client

**Description:** Move from `pricing/rates.rs` into `src/outbound.rs`: the client builder (ring provider install, user
agent, total and connect timeout, no redirects; `Err` kept as a fixed message), the retry loop over a list of
backoff waits (retry only when the attempt says so), the transport-error messages, and the capped body read
(`content-length` check, then chunk by chunk). The cap and the waits are parameters. `rates.rs` keeps its parsing,
storing and `Timing` and calls the shared code. No behaviour change.

**Acceptance criteria:**
- [x] `tests/rates.rs` and the rates unit tests pass unedited
- [x] Unit tests next to the moved code: the loop stops on success, retries only retryable failures, gives up after the
      last wait; the body cap refuses by `content-length` and by streamed size

**Verification:** `make test && make lint`
**Dependencies:** None
**Files:** `src/outbound.rs`, `src/pricing/rates.rs`, `src/lib.rs`
**Scope:** S

---

## Task 2: `HOSTLEDGER_WHOIS_URL`

**Description:** `Config.whois_url: Option<Url>`: unset → `https://ipwho.is`; empty → `None` (disabled); otherwise
`https`, or `http` to a loopback host. One URL validator shared with `HOSTLEDGER_RATES_URL`, each error naming its own
variable and never echoing the value. `Debug` redacts the password and query as for the rates URL.

**Acceptance criteria:**
- [x] Unit tests: default, empty disables, https and loopback http accepted, plain http / other schemes / garbage
      refused with the variable named, a password in the URL never in the error or `Debug`
- [x] Existing rates URL tests pass unedited

**Verification:** `make test && make lint`
**Dependencies:** Task 1
**Files:** `src/config.rs`
**Scope:** S

---

## Task 3: migration `0007_ip_whois` and `extras::repo`

**Description:** `migrations/{sqlite,postgres}/0007_ip_whois.sql` per the spec's Data section. `extras::repo`:
`load(addresses)` (one query, any number up to 256), `is_attached(address)` (one `EXISTS` over the three IP tables),
`store_success(address, data, now)` (upsert, clears the error), `store_failure(address, msg, now)` (upsert touching
only `last_error*`), `prune()` (deletes rows whose address is attached nowhere; returns the count).

**Acceptance criteria:**
- [x] Schema test: the table and columns exist on a fresh SQLite database; migrations idempotent on a second start
- [x] Repo tests: success then failure keeps the data and records the error; failure on a new address creates a row
      with null data; success clears the error; `load` returns only stored rows, in one query; `is_attached` true for
      an address on a server, a domain and a misc service, false otherwise; `prune` removes orphans only, incl. after a
      service edit drops an address and after a delete
- [x] PG paths compile

**Verification:** `make test && make lint`
**Dependencies:** Task 2
**Files:** `migrations/sqlite/0007_ip_whois.sql`, `migrations/postgres/0007_ip_whois.sql`, `src/extras/{mod,repo}.rs`,
`src/lib.rs`, `tests/extras_repo.rs`
**Scope:** M

---

## Task 4: `extras::whois` lookup client

**Description:** `is_public(IpAddr)` over the spec's range table (lead default 6; mapped IPv6 judged by the embedded
IPv4). `request_url(base, addr)` with the `fields` query. `parse(body)` per lead default 11. `Lookup`: optional
client (disabled when no URL), injectable clock, the one-per-second throttle, single flight by `try_lock`, the
cooldown set by the source's `429` (`Retry-After` seconds, 1 h when missing, capped at 24 h). `lookup(db, addr)`
returns `Throttled(retry_after)` / `Disabled` / the stored item after a success or a recorded failure (timeout 5 s,
waits 1 s and 2 s through `outbound`).

**Acceptance criteria:**
- [x] Unit tests: every range in and out at its edges; IPv6 path in the URL; parse cases (success, reserved, other
      failure, invalid JSON, non-object, `success` missing, overlong and control-character strings, `country_code`
      checks, ASN 0 / negative / ≥ 2³² / string)
- [x] Mock-source tests (`tests/extras_whois.rs`, axum on an ephemeral port, request counter): success stored; 5xx
      then success → 2 requests; transport error retried; 4xx, malformed and oversize not retried; failure keeps the
      old data; `429` with and without `Retry-After` starts the cooldown and the next lookup makes no request until it
      ends (clock advanced, no sleep); second lookup inside a second → throttled, no request
- [x] Error messages never contain the URL, the body or the address

**Verification:** `make test && make lint`
**Dependencies:** Task 3
**Files:** `src/extras/whois.rs`, `src/extras/mod.rs`, `tests/extras_whois.rs`
**Scope:** M

---

## Task 5: `/api/whois` routes, wiring, daily prune

**Description:** `extras::handlers`: `GET /api/whois?addresses=` and `POST /api/whois/lookup` per the spec's HTTP API
(validation order: address valid → public → attached → enabled → throttle). `AppState.whois` built from
`Config.whois_url` in `http/mod.rs`; routes merged there. `due_loop` calls `extras::repo::prune` after the sweep.

**Acceptance criteria:**
- [x] API tests: `GET` with stored, never-looked-up and private addresses (one item each, request order, duplicates
      once, canonical form); 0 or 257 addresses and an invalid one → `422 fields.addresses`; `GET` makes no upstream
      request; `POST` success, recorded failure (`200` with old data), invalid / private / unattached → `422
      fields.address` and no upstream request; disabled → `409` and `GET` says `enabled: false, source: null`;
      throttled → `429` with `Retry-After`; signed out `401`; Bearer allowed; cookie `POST` without CSRF `403`
- [x] Scheduler unit test or repo test proves the prune runs with the sweep
- [x] curl walk-through for Checkpoint A recorded

**Verification:** `make test && make lint`; curl against `make run` with a local mock source
**Dependencies:** Task 4
**Files:** `src/extras/handlers.rs`, `src/http/mod.rs`, `src/pricing/scheduler.rs`, `tests/extras_api.rs`
**Scope:** M

---

## Checkpoint A
- [x] All green; curl walk-through (lookup success, failure keeping data, private, unattached, throttled, source `429`
      cooldown, disabled, signed out) against a mock source in the PR description

---

## Task 6: whois client in the dashboard

**Description:** `whois/schemas.ts` (Zod: item, list response with `enabled` / `source`, integer `asn` and times),
`whois/api.ts` (`whoisQuery(addresses)` keyed `['whois', …addresses]`, disabled for none; `useLookup` mutation that
writes the returned item into every cached whois list holding that address and surfaces `Retry-After` on `429`),
`whois/format.ts` (the line `JP · Tokyo, Tokyo · AS2516 KDDI` with the fallbacks of lead default 13; the date line:
looked up, 90-day staleness, failure newer than success; `ipVersion(address)` → `'IPv4'` / `'IPv6'` (a `:` →
IPv6, lead default 15)).

**Acceptance criteria:**
- [x] vitest: schema accepts the spec shapes and refuses a fractional `asn` / missing `public`; query reads
      `/api/whois?addresses=` with commas and IPv6 unencoded colons as the core expects; mutation updates the cache;
      format cases (missing parts, ISP fallback, region equal to city, staleness at 89 / 90 days, failure older or newer
      than success); `ipVersion` for IPv4, IPv6 and IPv4-mapped IPv6 (`::ffff:192.0.2.1` → IPv6)

**Verification:** typecheck, vitest
**Dependencies:** Checkpoint A
**Files:** `dashboard/src/whois/{schemas,api,api.test,format,format.test}.ts`
**Scope:** S

---

## Task 7: IPs card with version badge and whois

**Description:** `components/service/IpWhois.tsx`: one address row (the `Badge` with the text "IPv4" / "IPv6", one neutral style
for both, before the address; address wraps; whois line or "Not looked up yet" /
"Private address"; date line; Look up / Refresh button ≥ 44 px with the address in its accessible name while
`enabled` and `public`; pending state; "Try again in n s" on `429`). `AttachCards` in `DetailCards.tsx` renders the
rows and the source note. `e2e/start-core.mjs` starts a loopback Node mock source (fixed answers per address, a
failing address, a counter endpoint) before the core and sets `HOSTLEDGER_WHOIS_URL`. `e2e/whois.spec.ts` written
first.

**Acceptance criteria:**
- [x] `whois.spec.ts` green on both browsers: on a server, a domain and a misc detail page, each address shows its "IPv4" /
      "IPv6" badge as text (also with whois disabled); look up → line shown and
      kept after a reload; the same address on two items shows one result; a failing address keeps its old line and
      shows the failure; a private address has no button; a fast second click shows the retry hint; the source note
      names the mock's host
- [x] Existing detail-page e2e (`servers.spec.ts`, `domains.spec.ts`, `misc.spec.ts`) and the matrix pass unedited
      (except the three IPs-card row assertions, matched by address since dcd0599, approved by the lead)
- [x] Local and slowest-CI-job e2e time recorded: local (2 workers, chromium + webkit) whois + servers + domains +
      misc + matrix 272 tests in 7.5 min; CI run 50751507549 slowest e2e step 2m59s (shard 3/4)

**Verification:** typecheck, vitest, build, e2e
**Dependencies:** Task 6
**Files:** `dashboard/src/components/service/{IpWhois,DetailCards}.tsx`, `dashboard/src/strings.ts`,
`dashboard/e2e/{start-core.mjs,whois.spec.ts}`
**Scope:** M

---

## Task 8: matrix with looked-up IPs

**Description:** `auth.setup.ts` looks up the seeded detail items' public IPs through the API (the mock answers with
an IPv6 address and a 200-character organisation) and asserts them once; `admin.ts` documents them. The matrix's
existing detail routes then render filled IPs cards at every width, light and dark.

**Acceptance criteria:**
- [ ] Matrix green on both browsers: no overflow at any width, axe clean at 360 and 1440, the whois line present on
      the seeded detail routes
- [ ] Slowest-CI-job e2e time recorded (< 5 min)

**Verification:** e2e
**Dependencies:** Task 7
**Files:** `dashboard/e2e/{auth.setup,admin,matrix.spec}.ts`
**Scope:** S

---

## Task E (conditional): e2e in tenths

**Trigger:** the slowest CI job's e2e step passes ≈ 4.5 min after any dashboard task; runs before the next task.

**Description:** `.github/workflows/ci.yml`: the `dashboard-e2e` matrix from 4 jobs running eighths to 5 jobs running
tenths (1 10 / 2 9 / 3 8 / 4 7 / 5 6) with `--shard=$q/10`; the merge job and the "every shard passed" check cover
all five. Commit `ci(ci): …` on its own.

**Acceptance criteria:**
- [ ] CI green; per-job e2e step time recorded before and after; per-tenth test counts equal local
      `playwright test --list --shard=k/10` (no test lost or doubled)

**Verification:** CI run on the PR
**Dependencies:** the trigger
**Files:** `.github/workflows/ci.yml`
**Scope:** S

---

## Checkpoint B
- [ ] ego-browser QA subagent at 1440 / 1024 / 768 / 390 / 320, light + dark: the IPs card on a server, a domain and a
      misc detail page (IPv4 / IPv6 badges, not looked up, looked up, failed, private, stale, retry hint, long organisation, IPv6), against
      the mock source; owner looks

---

## Checkpoint C
- [ ] CI green with every e2e job within 5 min; Success Criteria 1–7 met and mapped to tests in the spec; spec status
      → "implemented"; `HOSTLEDGER_WHOIS_URL` row in SPEC-foundation's Configuration table
- [ ] Owner review; merge PR (rebase); release (core 0.9.0, dashboard 0.9.0 expected)
