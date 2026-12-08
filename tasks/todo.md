# Tasks: foundation

Spec: [docs/spec/SPEC-foundation.md](../docs/spec/SPEC-foundation.md) · Plan: [tasks/plan.md](plan.md)

Definition of done for every task: tests pass on SQLite,
`cargo clippy --workspace --all-targets -- -D warnings` and `cargo fmt --all -- --check` clean.
PG: code paths and PG tests are written, but PG tests **skip** while `TEST_DATABASE_URL` is unset
(decided 2026-12-08). PG deferred until cluster deployment (decided 2026-12-08): PG verification is NOT required for Checkpoint C.

---

## Task 0: Repo init

**Description:** Make the working directory a git repo with ignores, and check toolchains.

**Acceptance criteria:**
- [ ] `git init` done; `.gitignore` covers `target/`, `web/node_modules/`, `web/dist/`, `web/.output/`, `.env`, `.env.*` (except `.env.example`), `data/`, `*.db*`, `.DS_Store`
- [ ] Toolchain versions recorded in plan Risks if they differ from spec (rustc, node, pnpm, docker)

**Verification:**
- [ ] `git status` shows only `docs/`, `tasks/`, `.gitignore`
- [ ] `rustc --version`, `node --version`, `pnpm --version`, `docker --version` printed

**Dependencies:** None
**Files:** `.gitignore`
**Scope:** XS

---

## Task 1: Spike — Cargo workspace + sqlx `Any` round-trip

**Description:** Create the workspace and binary crate with the spec's Rust dependencies, then prove
sqlx 0.9.1 `Any` handles our portable schema on both backends. Kept as a regression test.

**Acceptance criteria:**
- [ ] Test creates a table with BIGINT id, BOOLEAN/INTEGER flag, BIGINT cents, TEXT date, BIGINT unix ts; inserts with `$N` placeholders + `RETURNING id`; upserts with `ON CONFLICT`; reads back exact values as `i64`, `bool`, `String`
- [ ] Runs against SQLite temp file; PG variant written and skipped unless `TEST_DATABASE_URL` is set (PG run deferred)
- [ ] `sqlx::migrate!` with two dirs, selected at runtime, runs on an `AnyPool`
- [ ] Written result: "Any works" or "fallback to typed pools" + reason, appended to spec Open Question 2

**Verification:**
- [ ] `cargo test -p hostledger --test any_types` green on SQLite
- [ ] `TEST_DATABASE_URL=postgres://… cargo test -p hostledger --test any_types` green on PG

**Dependencies:** Task 0
**Files:** `Cargo.toml`, `crates/hostledger/Cargo.toml`, `crates/hostledger/src/main.rs`, `crates/hostledger/tests/any_types.rs`, `crates/hostledger/migrations/{sqlite,postgres}/0001_init.sql`
**Scope:** M

---

## Task 2: Spike — TanStack Start SPA build + CSP

**Description:** Scaffold `web/` as a TanStack Start app in SPA mode (`spa.enabled: true`) with one
placeholder route; build it and inspect `_shell.html` for inline scripts/styles.

**Acceptance criteria:**
- [ ] `pnpm --dir web build` emits `_shell.html` + hashed assets under one output dir
- [ ] Inventory of inline `<script>`/`<style>` in the shell, and whether their content is stable across two builds
- [ ] Decision written into spec Open Question 1: build-time hash, nonce, or no inline at all
- [ ] Any version that had to deviate from the spec table (TS 7, Vite 8…) recorded in the spec

**Verification:**
- [ ] Build succeeds twice; diff of the two `_shell.html` files saved in the spike notes
- [ ] Serving the output with a static server under the base CSP (`script-src 'self'` + chosen hash) shows no CSP errors in the browser console

**Dependencies:** Task 0
**Files:** `web/package.json`, `web/vite.config.ts`, `web/tsconfig.json`, `web/src/routes/__root.tsx`, `web/src/routes/index.tsx`
**Scope:** M

---

## Checkpoint A: spike decisions
- [ ] Both spike outcomes written into the spec
- [ ] If either fallback was chosen, spec updated and re-approved by the human
- [ ] Human review before Phase 2

---

## Task 3: Config loading and validation

**Description:** `config.rs` per spec Configuration table: `.env` then process env (env wins),
defaults, `HOSTLEDGER_DB_USER/PASSWORD` override for PG, redacted `Debug`.

**Acceptance criteria:**
- [ ] Every variable in the table parsed; invalid `DATABASE_URL` scheme, bad `HOSTLEDGER_ADDR`, `HOSTLEDGER_DB_*` with SQLite → error naming the variable
- [ ] `format!("{config:?}")` never contains any password
- [ ] Bool parsing: `1/true/yes` (case-insensitive) is true, anything else false

**Verification:**
- [ ] `cargo test -p hostledger config::` covers each bullet above

**Dependencies:** Task 1
**Files:** `crates/hostledger/src/config.rs`, `crates/hostledger/src/main.rs`
**Scope:** S

---

## Task 4: DB pool, SQLite file safety, PG retry, migrations

**Description:** `db/` module: open `AnyPool` from config, `Backend` enum, `DbBool` newtype (moved from `tests/any_types.rs`),
SQLite pragmas via `after_connect` (WAL, FK, busy_timeout)
and file/dir permissions, PG pool limits and 30 s startup retry, per-backend migration runner, `ping()`.

**Acceptance criteria:**
- [ ] New SQLite dir `0700` (only when it didn't exist), file `0600`; existing dir permissions untouched
- [ ] `PRAGMA journal_mode` = wal, `foreign_keys` = 1 verified in a test
- [ ] PG unreachable → retries with backoff, fails after ~30 s with a message containing the host (not the password)
- [ ] Migrations apply on empty DB and are a no-op on second start, both backends

**Verification:**
- [ ] `cargo test -p hostledger --test db` on SQLite and PG
- [ ] Manual: start with PG stopped, observe retry logs then clean exit code ≠ 0

**Dependencies:** Tasks 1, 3
**Files:** `crates/hostledger/src/db/mod.rs`, `src/db/sqlite.rs`, `src/db/migrate.rs`, `tests/db.rs`
**Scope:** M

---

## Task 5: HTTP core

**Description:** axum router with `AppState`, `AppError` → JSON error envelope, `/healthz` (2 s timeout),
`/api` fallback 404 JSON, panic → 500 JSON, security headers, graceful shutdown (10 s drain).

**Acceptance criteria:**
- [ ] `/healthz` → `200 ok\n`; with closed pool → `503 unhealthy\n` within 2.5 s
- [ ] `/api/nope` → `404 {"error":"not found"}`; a test handler that panics → `500` JSON
- [ ] Headers on every response: nosniff, DENY, same-origin, no-store (non-assets), CSP; HSTS only with `HOSTLEDGER_BEHIND_TLS_PROXY`

**Verification:**
- [ ] `cargo test -p hostledger --test http` on both backends
- [ ] Manual: `curl -i localhost:8080/healthz` with each `DATABASE_URL`

**Dependencies:** Task 4
**Files:** `crates/hostledger/src/http/mod.rs`, `src/http/error.rs`, `src/http/middleware.rs`, `src/main.rs`, `tests/http.rs`
**Scope:** M

---

## Checkpoint B: server runs on both backends
- [ ] Spec Success Criteria 1, 2, 4, 6 pass
- [ ] All tests green on SQLite (PG deferred); clippy/fmt clean

---

## Task 6: Embed SPA

**Description:** `rust-embed` `web/dist/client/` (not `dist/server/`); the web build (`web/scripts/csp-hashes.mjs`) hashes every inline
`<script>` in `_shell.html` into `csp-script-hashes.txt`, which the binary validates and appends to the CSP at startup (no `build.rs`); serve existing files (`/assets/*` immutable),
everything else non-`/api` → `_shell.html` (`no-store`); CSP gets the build-time script hash per Checkpoint A decision.

**Acceptance criteria:**
- [ ] `GET /` and `GET /servers/123` → shell HTML 200
- [ ] `GET /assets/<hashed>.js` → 200 with `Cache-Control: public, max-age=31536000, immutable`
- [ ] Shell loads in a browser with zero CSP violations
- [ ] `cargo build` without a web build gives a clear compile error or placeholder shell (decide, document)

**Verification:**
- [ ] `cargo test -p hostledger --test spa`
- [ ] Manual: open `http://127.0.0.1:8080/servers/123`, DevTools console clean

**Dependencies:** Tasks 2, 5
**Files:** `crates/hostledger/src/http/spa.rs`, `crates/hostledger/build.rs`, `src/http/middleware.rs`, `tests/spa.rs`
**Scope:** M

---

## Task 7: CLI

**Description:** clap CLI with
`serve` (default) and `version`/`--version` printing `HOSTLEDGER_VERSION` (build-time, default `dev`).

**Acceptance criteria:**
- [ ] `hostledger version` and `hostledger --version` print the version; no args → serve
- [ ] Unknown subcommand → usage error, exit code 2

**Verification:**
- [ ] `cargo test -p hostledger --test cli`

**Dependencies:** Task 5
**Files:** `crates/hostledger/src/cli.rs`, `src/main.rs`, `Cargo.toml`, `tests/cli.rs`
**Scope:** M

---

## Task 8: Makefile, dev proxy, success-criteria run

**Description:** `Makefile` targets `build`, `test`, `lint` (`test-pg` deferred with PG);
Vite dev server proxies `/api` and `/healthz` to `127.0.0.1:8080`; run every spec Success Criterion.

**Acceptance criteria:**
- [x] `make build` produces a release binary that runs with no Node on PATH
- [x] `pnpm --dir web dev` shows the placeholder page with `/healthz` proxied

**Verification:**
- [x] `make build && make test && make lint`
- [x] Spec Success Criteria 1–6 checked off with evidence (commands + output) in this file (SQLite only; PG parts deferred)

**Dependencies:** Tasks 6, 7
**Files:** `Makefile`, `web/vite.config.ts`, `.env.example`
**Scope:** S

**Evidence (2026-12-08):**

```
$ make build; make test; make lint        # exit 0 / 0 / 0
build: Finished `release` profile [optimized]
test:  9 test binaries, 44 passed, 0 failed (PG tests skip: TEST_DATABASE_URL unset)
lint:  cargo fmt --check OK; clippy -D warnings OK; pnpm --dir web exec tsc --noEmit OK

# SC 1, 3, 5, 6 — release binary, no Node on PATH, fresh scratch dir
$ env -i PATH=/usr/bin:/bin HOME=$HOME DATABASE_URL=sqlite://<scratch>/newdir/x.db \
    HOSTLEDGER_ADDR=127.0.0.1:18089 ./target/release/hostledger &
$ env -i PATH=/usr/bin:/bin sh -c 'command -v node'   → (none)
GET /healthz              → HTTP/1.1 200 OK, body "ok"
GET /servers/123          → 200, content-type: text/html; charset=utf-8, cache-control: no-store, <title>hostledger</title>
GET /assets/index-BfrhyCW-.js → 200, cache-control: public, max-age=31536000, immutable
GET /api/nope             → 404 {"error":"not found"}
$ stat -f "%Sp" newdir newdir/x.db  → drwx------ / -rw-------
$ kill -TERM <pid>; wait   → exit=0 ("shutdown signal received, draining" … "server stopped")

# Dev proxy — release binary on 127.0.0.1:8080, then `pnpm --dir web dev --strictPort`
GET :3000/healthz   → 200 "ok"         (proxied)
GET :3000/api/nope  → 404 {"error":"not found"} (proxied)
GET :3000/          → 200, <title>hostledger</title>
```

- SC 2 (PG down / unreachable) and the PG half of SC 1 / SC 5: deferred with PG.
- SC 4 (header set): covered by the http integration tests inside `make test`.

---

## Checkpoint C: foundation complete
- [ ] All spec Success Criteria met
- [ ] Spec status → implemented; capability map updated
- [ ] Human review before `frontend-shell` spec
