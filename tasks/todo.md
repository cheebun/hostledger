# Tasks: auth

Spec: [docs/spec/SPEC-auth.md](../docs/spec/SPEC-auth.md) · Plan: [tasks/plan.md](plan.md)

Definition of done for every task: `make test && make lint` green (clippy `-D warnings`, fmt); for dashboard tasks
also `pnpm --dir dashboard typecheck`, `test`, `build`, `e2e`. No `unwrap()`/`expect()` outside tests; no secret
(password, session, CSRF or API token) in any log line or error body; tests written first for every behaviour.

---

## Task 1: Users, first-run admin, `passwd`

**Description:** Add `bcrypt` (0.19), `sha2` (0.11), `getrandom` (0.4), `base64` (0.23) to `Cargo.toml`. Migration
`0002_auth` in `migrations/sqlite` and `migrations/postgres` (users, sessions, api_tokens per spec). `src/auth/`
module: password hash/verify (cost 12, `spawn_blocking`), users repository, `ensure_admin(config)` at startup
(generated password printed once to stderr, not via tracing), `hostledger-core passwd` reading stdin.

**Acceptance criteria:**
- [x] Empty DB + env password → admin created; + no env password → 20-char password on stderr only; second start ignores env
- [x] `passwd` with stdin sets the password, drops all sessions; 7- or 73-byte input rejected; no user → non-zero exit
- [x] A `$2y$` and a `$2a$` hash from another implementation verify

**Verification:** `make test && make lint`; both migration dirs have `0002`.
**Dependencies:** None
**Files:** `Cargo.toml`, `Cargo.lock`, `migrations/{sqlite,postgres}/0002_auth.sql`, `src/auth/{mod,password,users}.rs`, `src/cli.rs`, `src/main.rs`, `src/lib.rs`, `tests/auth_users.rs`
**Scope:** M

---

## Task 2: Sessions, protected `/api`, CSRF

**Description:** `GET /api/auth/session`, `POST /api/auth/login`, `POST /api/auth/logout`; cookie
`hostledger_session` (attributes per spec, `Secure` behind TLS proxy); sessions stored as SHA-256 with a CSRF token,
7-day absolute expiry, lazy cleanup on login; `Principal` extractor; every non-public `/api` route → `401` without a
principal; CSRF layer for cookie-authenticated unsafe methods; login requires JSON content type and same-origin
`Origin` when present; dummy-hash verify for unknown emails.

**Acceptance criteria:**
- [x] Login → cookie → `GET /api/auth/session` 200; expired / unknown / logged-out cookie → 401
- [x] Unsafe method with cookie: no/wrong `X-CSRF-Token` → 403, correct → passes
- [x] Login with foreign `Origin` or non-JSON body → rejected; `/api/version`, `/healthz` stay public

**Verification:** `make test && make lint`
**Dependencies:** Task 1
**Files:** `src/auth/{session,principal,csrf,handlers}.rs`, `src/http/mod.rs`, `tests/auth_session.rs`
**Scope:** M

---

## Task 3: Throttling, client IP, login log lines

**Description:** In-memory sliding-window limiters (per IP, per email; 10/min; key cap 10 000, fail closed), known-IP
list (64) exempt from the email limiter, client IP from the peer or right-most `X-Forwarded-For` behind the TLS
proxy, `429` + `Retry-After`, the three log lines (target `hostledger::auth`, `from=` before `user=`), rate-limited
line at most once per minute per IP; the email in the log is Debug-quoted so it cannot forge a line.

**Acceptance criteria:**
- [x] 11th attempt in a minute from one IP → 429; owner's known IP still signs in while the email limiter is full
- [x] Key cap reached → new keys refused; `X-Forwarded-For` ignored unless behind TLS proxy
- [x] Log lines: `from=` before `user=`; an email containing a newline stays on one quoted line

**Verification:** `make test && make lint`
**Dependencies:** Task 2
**Files:** `src/auth/{limiter,client_ip}.rs`, `src/auth/handlers.rs`, `README.md`, `tests/auth_throttle.rs`, `tests/auth_log.rs`
**Scope:** M

---

## Task 4: API tokens and password change

**Description:** `GET/POST /api/tokens`, `DELETE /api/tokens/{id}` (session only); Bearer auth in `Principal`
(`hl_` tokens, SHA-256 lookup, cookie ignored, no CSRF); `last_used_at` at most once a minute;
`PUT /api/auth/password` (session only, keeps current session, drops others, `422` on wrong current password).

**Acceptance criteria:**
- [x] Create shows the token once; list never does; revoke → that token 401; names validated (1–64, unique)
- [x] Bearer reaches a protected route without CSRF but gets 403 on `/api/tokens` and `/api/auth/password`
- [x] Password change: other sessions 401, current session OK, new password works, old fails

**Verification:** `make test && make lint`
**Dependencies:** Task 3
**Files:** `src/auth/{tokens,handlers,principal}.rs`, `src/http/mod.rs`, `tests/auth_tokens.rs`
**Scope:** M

---

## Checkpoint A
- [x] All green; curl walk-through recorded in the PR description

---

## Task 5: Dashboard sign-in

**Description:** `src/routes/login.tsx` (outside `/_app`), `src/auth/gate.ts` real implementation (session query,
redirect with sanitised `?redirect=`), `setRequestHeaders` → `X-CSRF-Token`, `onUnauthorized` → clear cache +
`/login`, sign-out item in sidebar and drawer, `Session` schema, strings in `src/strings.ts`.

**Acceptance criteria:**
- [x] vitest: redirect sanitising (`//x`, `https://x`, `/\x`, empty → `/`), gate on 200 / 401
- [x] Unauthenticated `/servers` → `/login?redirect=/servers` → sign in → `/servers`

**Verification:** typecheck, vitest, build; existing e2e still green (temporarily via a signed-in fixture if needed)
**Dependencies:** Checkpoint A
**Files:** `dashboard/src/routes/login.tsx`, `dashboard/src/auth/gate.ts(+test)`, `dashboard/src/api/{client,schemas}.ts`, `dashboard/src/components/layout/{Sidebar,MobileNav}.tsx`, `dashboard/src/strings.ts`
**Scope:** M

---

## Task 6: e2e signed in

**Description:** `e2e/start-core.mjs` passes a known admin; a Playwright setup project signs in once and saves
`storageState`; the matrix and frame/theme/compat specs use it; `/login` added to the matrix (signed out); new
`auth.spec.ts`: redirect round trip, wrong password message, sign out, sign-out clears access.

**Acceptance criteria:**
- [x] Matrix covers `/login` at all widths × modes with axe and touch targets
- [x] Full `pnpm --dir dashboard e2e` < 5 min locally and green in CI

**Verification:** e2e green chromium + webkit; CI `dashboard` job green
**Dependencies:** Task 5
**Files:** `dashboard/e2e/{start-core.mjs,auth.setup.ts,auth.spec.ts,matrix.spec.ts,fixtures.ts}`, `dashboard/playwright.config.ts`
**Scope:** M

---

## Checkpoint B
- [x] Owner signs in and out with `make run` at desktop and phone width — QA pass with ego-browser at 1440 and 390 px on 2026-12-14, all 9 checks passed (owner asked for a subagent test)

---

## Checkpoint C
- [x] CI green; spec Success Criteria 1–6 met; spec status → implemented
- [ ] Owner review; merge PR
