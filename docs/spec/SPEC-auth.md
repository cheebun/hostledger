# Spec: auth — V1

Status: approved 2026-12-14
Module: `auth` ([capability map](capability-map.md)); builds on [SPEC-foundation](SPEC-foundation.md) and
[SPEC-frontend-shell](SPEC-frontend-shell.md) (fills its auth seam).

## Objective

Lock hostledger to its owner. One account (decided 2026-12-14: **single user**), signed in with email + password
through the dashboard, kept signed in by a session cookie; scripts use named **API tokens** (decided 2026-12-14:
several named tokens, each revocable). Failed logins are throttled and logged in a form fail2ban can act on.

After this module: opening `http://127.0.0.1:8080` without a session lands on `/login`; every `/api` route except
the public ones answers `401` without a session or token.

## Tech Stack (new Rust dependencies)

Versions checked on crates.io 2026-12-14. `sha2`, `getrandom` and `base64` are already in `Cargo.lock` through sqlx.

| Crate | Version | Use |
|---|---|---|
| bcrypt | 0.19.3 | password hashes (`$2b$`, cost 12); verifies `$2a$/$2b$/$2y$` hashes imported from the previous database |
| sha2 | 0.11.3 | store session and API tokens as SHA-256, never in plain text |
| getrandom | 0.4.4 | 32-byte random session, CSRF and API tokens |
| base64 | 0.23.1 | URL-safe, unpadded token encoding |

No new frontend dependency. No cookie or session crate: one cookie, parsed and written by hand.

## Data (migration `0002_auth`, SQLite + PostgreSQL)

```
users       id PK, email TEXT UNIQUE NOT NULL (stored lower-case), password_hash TEXT NOT NULL,
            created_at BIGINT, updated_at BIGINT
sessions    token_hash TEXT PK (hex SHA-256), user_id → users ON DELETE CASCADE, csrf_token TEXT NOT NULL,
            created_at BIGINT, expires_at BIGINT                        -- index on expires_at
api_tokens  id PK, user_id → users ON DELETE CASCADE, name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL,
            created_at BIGINT, last_used_at BIGINT NULL
```

Timestamps are unix seconds UTC (foundation rule). Single user means: at most one `users` row; the code never offers
a way to create a second one.

## First run and `passwd`

- At startup, if `users` is empty: create the admin from `HOSTLEDGER_ADMIN_EMAIL` (default `admin@localhost`) and
  `HOSTLEDGER_ADMIN_PASSWORD`. If no password is set, generate 20 random URL-safe characters and print them **once**
  to stderr, outside the tracing log, together with the email and a hint to change it (`passwd` or Settings).
  Afterwards the env values are ignored; they never overwrite an existing account.
- `hostledger-core passwd` reads the new password from stdin (never argv), checks it (8–72 bytes, bcrypt's limit),
  stores it, and deletes every session. Exits non-zero with a message when the database has no user.

## HTTP API

All bodies are JSON; errors use the foundation envelope. Public routes: `/healthz`, `GET /api/version`,
`GET /api/auth/session`, `POST /api/auth/login`. Every other `/api` route requires a session **or** a Bearer token.

| Route | Auth | Result |
|---|---|---|
| `GET /api/auth/session` | — | `200 {"email","csrf_token"}` for a valid session, else `401` |
| `POST /api/auth/login` `{"email","password"}` | — | `200` same body + `Set-Cookie`; `401 {"error":"invalid email or password"}`; `429 {"error":"too many attempts"}` + `Retry-After` |
| `POST /api/auth/logout` | session + CSRF | `204`, session row deleted, cookie cleared |
| `PUT /api/auth/password` `{"current_password","new_password"}` | session + CSRF | `204`; every other session deleted; wrong current → `422` on `current_password` |
| `GET /api/tokens` | session | `200 [{"id","name","created_at","last_used_at"}]` |
| `POST /api/tokens` `{"name"}` | session + CSRF | `201 {"id","name","created_at","token"}` — the only time the token is shown |
| `DELETE /api/tokens/{id}` | session + CSRF | `204`; unknown id → `404` |

- Password change and token management need a **session**: a Bearer token cannot mint or revoke tokens.
- Token names: 1–64 characters after trimming, unique per user (`422` otherwise).
- `email` on login is trimmed and lower-cased before lookup.

### Session cookie

`hostledger_session=<base64url 32 bytes>`; `HttpOnly; SameSite=Lax; Path=/`; `Secure` when
`HOSTLEDGER_BEHIND_TLS_PROXY` is set; lifetime **7 days** from login (absolute, no sliding). The database keeps only
the SHA-256 of the value. Expired rows are deleted lazily on each successful login.

### CSRF

- Cookie-authenticated `POST/PUT/PATCH/DELETE` must send `X-CSRF-Token` equal to the session's `csrf_token`
  (constant-time compare); otherwise `403 {"error":"csrf token missing or invalid"}`.
- A request with `Authorization: Bearer …` is authenticated by the token alone; its cookie is ignored and no CSRF is
  required.
- `POST /api/auth/login` (no session yet) requires `Content-Type: application/json`, and, when an `Origin` header is
  present, it must match the request's own origin. A cross-site form or script can therefore not log the browser in.

### API tokens

`hl_` + base64url(32 random bytes). Looked up by SHA-256; unknown or revoked → `401`. `last_used_at` is written at
most once per minute per token.

### Throttling and the fail2ban line

- Per source IP: 10 login attempts per minute. Per email: 10 per minute, except from IPs that have signed in
  successfully before (in-memory list of the last 64), so a stranger cannot lock the owner out.
- Both limiters are in-memory sliding windows with a key cap (10 000); a new key beyond the cap is refused (fail
  closed). Refusals happen before the bcrypt check. A restart clears them (accepted: single process).
- Unknown email still runs one bcrypt verify against a fixed dummy hash, so timing does not reveal whether the
  email exists.
- Source IP: the socket peer; the right-most `X-Forwarded-For` entry only when `HOSTLEDGER_BEHIND_TLS_PROXY` is set.
- Log lines (tracing, target `hostledger::auth`), field order fixed for filters, the attacker-controlled email last:
  - `login failed from=<ip> user=<email>` (WARN)
  - `login rate-limited from=<ip>` (WARN, at most once per minute per IP)
  - `login ok from=<ip> user=<email>` (INFO)
- `docs/fail2ban.md` ships a filter (`failregex = login (failed|rate-limited) from=<HOST>`) and a jail example.

## Dashboard

- `/login` route outside the `/_app` frame: email, password, submit; errors from the API shown inline; a
  `?redirect=` path (same-origin, must start with `/`, not `//`) is followed after sign-in.
- `src/auth/gate.ts`: `requireSession` loads `GET /api/auth/session` through the query client; `401` → redirect to
  `/login?redirect=<current path>`. The allow-all shortcut is removed.
- `setRequestHeaders` adds `X-CSRF-Token` from the session query; `onUnauthorized` clears the query cache and
  redirects to `/login`.
- Sign out: an item in the frame (sidebar footer on desktop, drawer on phones) → `POST /api/auth/logout` → `/login`.
- Token management UI and the password form belong to `settings`; this module only provides their API.
- All strings in `src/strings.ts`, English only.

## Testing Strategy

- Rust integration tests (temp SQLite per test; PG variants compiled, run when `TEST_DATABASE_URL` is set):
  first-run creation with and without env password; env ignored once a user exists; login success / wrong password /
  unknown email; cookie attributes with and without TLS proxy; session expiry; logout; CSRF missing / wrong /
  correct; Bearer without CSRF; Bearer cannot reach `/api/tokens`; token create shows the value once, list never
  does, revoke → `401`; password change keeps the current session and drops the others; per-IP and per-email limits,
  known-IP exemption, key-cap fail-closed; login with a foreign `Origin` → `403`; log lines contain `from=` before
  `user=`; `passwd` via stdin.
- Imported-hash check: a `$2y$`/`$2a$` hash produced by another bcrypt implementation verifies.
- vitest: redirect sanitising (`//evil`, `https://…`, `/\\evil` → `/`), gate behaviour on 200/401.
- Playwright: the core under test starts with a known admin; a setup project signs in once and shares
  `storageState`, so the existing matrix runs signed in. New: `/login` in the matrix (widths × modes, axe, touch
  targets), unauthenticated visit → `/login` → sign in → back to the original page, wrong password message, sign out.

## Boundaries

- **Always**: tokens and sessions stored hashed; passwords only via stdin or the API body, never argv or logs.
- **Ask first**: any dependency beyond the table; changing cookie lifetime or limiter numbers.
- **Never**: log a password, a session token, an API token or a CSRF token; return why a login failed beyond
  "invalid email or password"; relax the CSP for the login page.

## Success Criteria

1. Without a session, every dashboard route redirects to `/login`; `/api/*` (except the three public ones) → `401`.
2. Sign in, reload, navigate: still signed in; sign out → back to `/login`, old cookie rejected.
3. A Bearer token works with `curl` against a protected route; after revoke → `401`.
4. 11 bad passwords in a minute from one IP → `429` and one `rate-limited` log line; the fail2ban filter in the docs
   matches the emitted lines (tested with `fail2ban-regex` in CI if available, else a Rust test with the same regex).
5. A password hash imported in `$2y$` form verifies.
6. CI green; the Playwright matrix now runs signed in and includes `/login`.

## Out of Scope (Deferred)

- More than one user, roles, sign-up, password reset by email
- Token scopes / expiry (every token has full API access)
- 2FA / WebAuthn
- Account email change and the token/password UI (→ `settings`)
- Persisting limiter state across restarts

## Open Questions

None blocking. Assumptions taken from the previous app's behaviour: 7-day absolute sessions, 10/min limits, bcrypt.
