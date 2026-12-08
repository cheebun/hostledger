# Spike: sqlx `Any` round-trip (Task 1)

Date: 2026-12-08 · Toolchain: rustc 1.100.1 (via `mise`) · Test: `crates/hostledger/tests/any_types.rs`

## Verdict

**Any works on SQLite**, with one workaround: booleans need a small `DbBool` decode newtype (below).
Everything else in the portable schema (BIGINT ids, i64 > 2^31, negative cents, TEXT dates,
BIGINT unix ts, nullable TEXT, `$N` placeholders, `RETURNING`, `ON CONFLICT`, `migrate!` on `AnyPool`)
works unchanged. No fallback to typed pools needed.

**PG: not run (no PG available).** The PG test body is identical and compiles with the postgres driver;
it skips while `TEST_DATABASE_URL` is unset. PG verification is still owed before Checkpoint C.

## Resolved versions (Cargo.lock)

| Crate | Version |
|---|---|
| sqlx / sqlx-core / sqlx-sqlite / sqlx-postgres | 0.9.1 |
| tokio | 1.54.1 |
| libsqlite3-sys (bundled SQLite) | 0.40.0 |
| rustls | 0.23.48 |

Manifest uses short version strings (`"0.9"`, `"1"`); exact versions are pinned by `Cargo.lock`.
No deviation from the spec table.

## sqlx features

`default-features = false`, features: `any`, `sqlite`, `postgres`, `runtime-tokio`, `tls-rustls`, `migrate`, `macros`.

- `tls-rustls` still exists in 0.9.1 as a backwards-compatible alias for `tls-rustls-ring-webpki`.
- `macros` is **required** for `sqlx::migrate!` (not in the spec's list; add it there).
- Default features (`any, macros, migrate, json`) are turned off to keep `json`/mysql out.

## What worked

- `sqlx::migrate!("migrations/sqlite")` / `("migrations/postgres")` as two `static Migrator`s,
  chosen at runtime by backend, `.run(&AnyPool)`; second run is a no-op (`_sqlx_migrations` has 1 row).
- `$1..$N` placeholders on SQLite through Any.
- `INSERT ... RETURNING id` decoded as `i64`; `ON CONFLICT (col) DO UPDATE SET ... = excluded.col RETURNING id`
  returns the existing row id.
- `i64` (5_000_000_000, -5_000_000_000, -12_345, 0), `String`, `Option<String>` (NULL and Some) decode exactly.
- Binding a Rust `bool` works on both: the SQLite Any driver maps it to INTEGER 0/1 (also in `WHERE flag = $1`).
- SQLite WAL + foreign keys: URL params don't support `journal_mode`, so `AnyPoolOptions::after_connect`
  runs `PRAGMA journal_mode = WAL` and `PRAGMA foreign_keys = ON` (FK is already sqlx's default; busy_timeout
  defaults to 5 s). Test asserts `journal_mode = wal`, `foreign_keys = 1`.

## What failed + workarounds

1. **Column declared `BOOLEAN` on SQLite breaks the whole row.** Any query selecting it fails with
   `ColumnDecode { index: "flag", source: AnyDriverError("Any driver does not support the SQLite type SqliteTypeInfo(Bool)") }`
   (the SQLite→Any type mapping has no Bool). → SQLite DDL must declare flags `INTEGER`, as the spec already says.
   Never use `BOOLEAN` in `migrations/sqlite`.
2. **Plain `bool` can't decode a SQLite INTEGER via Any.** INTEGER maps to `AnyValueKind::BigInt`, and
   `Decode<Any> for bool` only accepts `Bool`. → `DbBool(bool)` newtype in the test (~20 lines): `compatible()` accepts
   Bool or any integer kind; `decode` tries `bool`, then falls back to `i64 != 0`. Works for PG BOOLEAN too.
   The test asserts plain `bool` still fails on SQLite so a future sqlx fix is noticed.
   **Task 4 should move `DbBool` into `src/db/` and every repository reads flags through it.**
3. `PRAGMA journal_mode` can't go in the SQLite URL → `after_connect` (above).
4. Minor: `cargo` 1.100 manifest lint `unused_dependencies` warns that `sqlx` is unused by `src/` (only tests use it).
   Not a clippy error; disappears once `src/db/` exists (Task 4).

## Commands run

```
cargo test -p hostledger --test any_types        # 2 passed (sqlite ran; postgres printed skip message)
cargo clippy --workspace --all-targets -- -D warnings   # ok (manifest warning above only)
cargo fmt --all -- --check                        # ok
```

Test output:

```
running 2 tests
skipping any_round_trip_postgres: TEST_DATABASE_URL is unset
test any_round_trip_postgres ... ok
test any_round_trip_sqlite ... ok
test result: ok. 2 passed; 0 failed
```
