# Spec: foundation — V1

Paths updated for the rename in SPEC-core-dashboard (2026-12-08).

Status: implemented 2026-12-08 (PostgreSQL verification deferred to cluster deployment)
Module: `foundation` ([capability map](capability-map.md))

## Objective

A runnable skeleton every later module builds on: one Rust binary that reads `.env`,
opens SQLite **or** PostgreSQL, runs migrations, serves the React SPA (from
`HOSTLEDGER_DASHBOARD_DIR`, see [SPEC-core-dashboard](SPEC-core-dashboard.md)) and a JSON `/api`, and exposes `/healthz`. No business features yet.

Done means: `hostledger-core` starts against SQLite and against PG with only `DATABASE_URL`
changed, `/healthz` returns `ok`, and the SPA shell loads in a browser.

## Tech Stack

Versions verified 2026-12-08 from crates.io / npmjs.com / static.rust-lang.org / nodejs.org.
Pin these in the lockfiles; minor bumps allowed later, majors are "ask first".

| Component | Version | Released |
|---|---|---|
| Rust (stable, edition 2024) | 1.100.1 | 2026-11-25 |
| axum | 0.8.9 | 2026-04-14 |
| sqlx (`any`, `sqlite`, `postgres`, `runtime-tokio`, `tls-rustls`, `migrate`, `macros`) | 0.9.1 | 2026-11-17 |
| tokio | 1.54.1 | 2026-10-21 |
| tower-http (`catch-panic`, `fs`) | 0.7.1 | 2026-08-31 |
| serde / serde_json | 1.0.229 / 1.0.157 | 2026-07-18 / 2026-12-07 |
| dotenvy | 0.15.7 | 2023-03-22 (stable, no newer release) |
| clap | 4.6.10 | 2026-11-24 |
| thiserror / anyhow | 2.0.21 / 1.0.105 | 2026-09-23 / 2026-11-23 |
| tracing / tracing-subscriber | 0.1.44 / 0.3.23 | 2025-12-18 / 2026-03-13 |
| time | 0.3.55 | 2026-08-01 |
| Node.js (build only, LTS "Lithium") | 26.14.0 | 2026-11-30 |
| @tanstack/react-start / react-router | 1.170.1 / 1.171.0 | 2026-12-05 |
| @tanstack/react-query | 5.108.6 | 2026-12-06 |
| react / react-dom | 19.3.1 | 2026-10-14 |
| zustand | 5.1.0 | 2026-11-06 |
| zod | 4.6.7 | 2026-10-12 |
| tailwindcss / @tailwindcss/vite | 4.3.5 | 2026-11-06 |
| @base-ui/react | 1.9.0 | 2026-10-09 |
| coss ui (copied in via `shadcn` CLI 4.24.1, `@coss/style` preset) | registry, not versioned | — |
| class-variance-authority | 0.7.1 | 2024-11-26 (latest) |
| clsx / tailwind-merge | 2.1.1 / 3.7.3 | 2024-04-23 / 2026-12-01 |
| vite | 8.4.1 | 2026-12-02 |
| typescript | 7.0.2 | 2026-07-08 |
| vitest / @playwright/test | 5.1.2 / 1.65.2 | 2026-11-25 / 2026-12-01 |

Password hashing (`auth` module) will use **bcrypt** so password hashes imported from the previous inventory database keep working.

## Configuration

Read once at startup: `.env` in the working directory (if present, via dotenvy), then the
process environment wins over `.env`. Invalid values abort startup with a message naming the variable.

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `sqlite://./data/hostledger.db` | `sqlite://<path>` or `postgres://...`; anything else → startup error |
| `HOSTLEDGER_DB_USER` / `HOSTLEDGER_DB_PASSWORD` | — | PG only; override user/password in `DATABASE_URL`. Set with SQLite → startup error |
| `HOSTLEDGER_ADDR` | `127.0.0.1:8080` | listen address |
| `HOSTLEDGER_BEHIND_TLS_PROXY` | false | `1/true/yes`: Secure cookies, HSTS, trust `X-Forwarded-For` |
| `HOSTLEDGER_ADMIN_EMAIL` / `HOSTLEDGER_ADMIN_PASSWORD` | `admin@localhost` / generated | first-run admin only; consumed by `auth` |
| `HOSTLEDGER_DASHBOARD_DIR` | — | dashboard build directory, read at startup; unset → API only (see [SPEC-core-dashboard](SPEC-core-dashboard.md)) |
| `HOSTLEDGER_RATES_URL` | Frankfurter (ECB) | exchange-rate source; `https` (`http` only to loopback); empty → never fetch. The one variable where empty differs from unset (see [SPEC-pricing](SPEC-pricing.md)) |
| `RUST_LOG` | `info` | tracing filter |

Secrets (`DATABASE_URL` password, `HOSTLEDGER_DB_PASSWORD`, `HOSTLEDGER_ADMIN_PASSWORD`, the password and query of
`HOSTLEDGER_RATES_URL`) are never logged; `Config`'s `Debug` impl redacts them.

## Database layer

Decision: **sqlx `Any` driver + portable SQL**, one pool type for both backends.

- `sqlx::any::install_default_drivers()` at startup; `AnyPool` from the resolved URL.
- SQL uses `$1, $2…` placeholders (accepted by both SQLite and PG), `RETURNING`, `ON CONFLICT`.
- Where dialects differ, branch on a `Backend { Sqlite, Postgres }` enum held next to the pool —
  only in the repository function that needs it, never in handlers.
- Portable column types for the new schema (applied by every later module):
  - ids: `BIGINT` PK (`INTEGER PRIMARY KEY` on SQLite, `BIGINT GENERATED ALWAYS AS IDENTITY` on PG)
  - money: `BIGINT` minor units (cents) — no floating point; the API exposes amounts as integer cents too
    (`*_cents` fields, decided 2026-12-17)
  - booleans: `BOOLEAN` on PG, `INTEGER 0/1` on SQLite (never `BOOLEAN` there), decoded via `DbBool`
  - dates: `TEXT 'YYYY-MM-DD'`; timestamps: `BIGINT` unix seconds UTC
- Migrations: `migrations/sqlite/*.sql` and `migrations/postgres/*.sql`, both embedded with
  `sqlx::migrate!`; the runner picks the set matching the backend. Each migration exists in
  both dirs with the same version number. Foundation ships `0001_init` with a `meta` table only.
- SQLite specifics: WAL, `foreign_keys=ON`, `busy_timeout=5000`, one pooled connection (single writer;
  an in-memory DB lives only as long as its connection).
  File safety: a missing parent directory is created `0700`; an existing directory's mode is never changed.
  A missing DB file is created `0600` before sqlx opens it. After opening, the DB file and any existing
  `-wal` / `-shm` side files are set to `0600`, including files that already existed with looser modes.
- PG specifics: pool max 10, acquire timeout 5 s, connect retry with backoff for 30 s at startup
  (so a container start order race doesn't kill the app), then fail.

Trade-off accepted: `Any` loses `query!` compile-time checking → every repository function is
covered by a test that runs against **both** backends (see Testing).

## HTTP surface (foundation only)

- `GET /healthz` → `200 ok\n`, or `503 unhealthy\n` if a `SELECT 1` fails within 2 s.
- No licence route: the MIT `LICENSE` (and, from the `deploy` module, third-party notices) ship as files
  with the source and inside the container image.
- `/api/*` router mounted, returns `404 {"error":"not found"}` for unknown routes.
- `GET /api/version` → `{"name":"hostledger-core","version":"…"}`, public.
- Everything else: the dashboard from `HOSTLEDGER_DASHBOARD_DIR`, or a `404` hint when it is unset —
  see [SPEC-core-dashboard](SPEC-core-dashboard.md) "Serving the dashboard" for the request contract.
- Middleware, applied to every response (security headers outermost so error responses carry them too):
  - a handler panic becomes `500 {"error":"internal server error"}`;
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`;
  - `Cache-Control: no-store`, except `/assets/*` (own immutable policy);
  - `Strict-Transport-Security: max-age=31536000` only when `HOSTLEDGER_BEHIND_TLS_PROXY` is set
    (the binary never terminates TLS itself);
  - `Content-Security-Policy` base value, with the dashboard's inline-script `'sha256-…'` hashes appended
    to `script-src` when one is configured (never `'unsafe-inline'`):
    `default-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'`
- `/api` error contract: every JSON error is `{"error":"<msg>"}` with `Content-Type: application/json; charset=utf-8`.
  Fixed bodies: `404 {"error":"not found"}`, `405 {"error":"method not allowed"}` (wrong method on an existing `/api` route, with `Allow`), `500 {"error":"internal server error"}` (internal details are logged, never returned).
  Validation: `422 {"error":"validation failed","fields":{"<field>":"<message>"}}`.
- Graceful shutdown on SIGINT/SIGTERM: stop accepting, drain in-flight requests up to 10 s, close the pool.

## CLI

`clap` subcommands; no subcommand = `serve`.

- `serve` — run the server (above)
- `version` / `--version` — prints build version (`HOSTLEDGER_VERSION` at build time, default `dev`)
- `passwd`, `import` — reserved names; implemented by `auth` and `data-transfer`

## Commands

```
# backend
cargo build --release                     # no dashboard build needed; it is served from HOSTLEDGER_DASHBOARD_DIR
cargo test --workspace                    # SQLite tests always; PG tests when TEST_DATABASE_URL is set
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all -- --check

# frontend
pnpm --dir dashboard install
pnpm --dir dashboard dev                        # Vite dev server, proxies /api and /healthz to 127.0.0.1:8080
pnpm --dir dashboard build                      # SPA build → dashboard/dist
pnpm --dir dashboard test                       # vitest
pnpm --dir dashboard lint && pnpm --dir dashboard typecheck

# full
make build                                # web build, then cargo build --release
# make test-pg — deferred with PG (cluster deployment)
```

## Project Structure

```
Cargo.toml                 workspace
crates/hostledger-core/    the binary
  src/main.rs              CLI entry
  src/config.rs            env/.env loading + validation
  src/db/                  pool, Backend enum, migrations runner
  src/http/                router, middleware, error envelope, SPA fallback, legal routes
  src/<module>/            one dir per capability module (added by later specs)
  migrations/sqlite/       *.sql
  migrations/postgres/     *.sql
  tests/                   integration tests (HTTP + DB), run per backend
dashboard/                 TanStack Start SPA (owned by frontend-shell)
docs/intent/ docs/spec/    intent and specs
```

## Code Style

- `cargo fmt` defaults; `clippy -D warnings`; no `unwrap()`/`expect()` outside tests and startup config.
- Errors: one `AppError` enum (`thiserror`) implementing `IntoResponse` → the `/api` JSON error contract. Handlers return `Result<_, AppError>`.
- Handlers are thin: parse + validate → repository/service call → JSON.

```rust
pub async fn healthz(State(app): State<AppState>) -> (StatusCode, &'static str) {
    match tokio::time::timeout(Duration::from_secs(2), app.db.ping()).await {
        Ok(Ok(())) => (StatusCode::OK, "ok\n"),
        _ => (StatusCode::SERVICE_UNAVAILABLE, "unhealthy\n"),
    }
}
```

## Testing Strategy

- Unit: `config` parsing (every variable, invalid values, precedence env > `.env`,
  `HOSTLEDGER_DB_*` with SQLite rejected, secret redaction in `Debug`).
- Integration (`tests/`): start the router on an ephemeral port per test.
  - Backend matrix: SQLite temp file always; PG when `TEST_DATABASE_URL` is set (CI always sets it),
    each test in its own schema/database.
  - `/healthz` ok and unhealthy (closed pool), SPA fallback vs. asset vs. `/api` 404, security headers, CSP, panic → 500.
  - Migrations apply cleanly on an empty DB and are idempotent on a second start, on both backends.
- Test cases are written from this spec.
- **Interim (2026-12-08)**: no PG available locally; PG tests skip when `TEST_DATABASE_URL` is unset.
  PG deferred until cluster deployment (decided 2026-12-08): Success Criteria 1–2 (PG parts) move to the `deploy` module; foundation closes on SQLite.

## Boundaries

- **Always**: run the test suite on both backends before declaring a task done; validate every env value; keep both migration dirs in lockstep.
- **Ask first**: adding a dependency not in the table above; a major version bump; any dialect-specific SQL in shared code; changing the error envelope.
- **Never**: commit `.env` or secrets; use floats for money; `'unsafe-inline'` in CSP; log secrets.

## Success Criteria

1. `DATABASE_URL=sqlite://./data/x.db hostledger-core` and `DATABASE_URL=postgres://… hostledger-core` both start, migrate, and answer `/healthz` with `ok`.
2. With PG stopped, `/healthz` returns `503` within 2.5 s; startup with PG unreachable fails after ~30 s with a clear message.
3. `GET /` and `GET /servers/123` in a browser load the SPA shell; `/assets/*` is served immutable; `/api/nope` returns `404` JSON.
4. Response headers match the middleware list in "HTTP surface" (tested).
5. `cargo test` passes on both backends; clippy and fmt clean; `pnpm build` output is embedded and the release binary runs with no Node on the host.
6. Fresh SQLite file is `0600`, newly created dir `0700`.

## Out of Scope (Deferred)

- Auth, sessions, CSRF, users — `auth` module
- Any domain table — owning modules
- Docker/systemd/CI — `deploy` module

## Open Questions

1. **CSP vs. TanStack Start SPA shell** — RESOLVED 2026-12-08 ([spike notes](spikes/spa-csp.md)): build-time sha256 hash, no nonce.
   `dashboard/dist/client/_shell.html` has 3 inline `<script>`s, no inline styles. One (dehydration, `u:<Date.now()>` + asset names)
   changes on every build, so hashes are **computed from the embedded shell in `build.rs`**, never hardcoded.
   Embed `dashboard/dist/client/` only. Side finding for `frontend-shell`: React error #418 (hydration mismatch) on every load, unrelated to CSP.
2. **sqlx `Any` maturity on 0.9.1** — RESOLVED on SQLite 2026-12-08 ([spike notes](spikes/sqlx-any.md)): `Any` works, no typed-pool fallback.
   Works as-is: runtime-selected `migrate!` (idempotent), `$N`, `RETURNING`, `ON CONFLICT … DO UPDATE … RETURNING`, i64/String/Option round-trips, binding `bool`.
   Constraints: SQLite DDL must never use `BOOLEAN` (row fails to load under `Any`); reading booleans goes through a `DbBool` newtype
   (accepts Bool or integer ≠ 0) in `src/db/`; WAL/foreign_keys/busy_timeout set via `after_connect` PRAGMAs, not the URL.
   PG: not run yet — `DbBool` on PG `BOOLEAN` and the whole PG path stay unverified until a PG run.
