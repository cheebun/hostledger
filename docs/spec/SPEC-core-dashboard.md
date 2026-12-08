# Spec Delta: hostledger-core + hostledger-dashboard

Status: approved 2026-12-08 (Open Questions resolved: no chart release for dashboard-only; `/api/version` public)
Changes: [SPEC-foundation](SPEC-foundation.md) (SPA embedding, CLI name, layout) and
[SPEC-deploy](SPEC-deploy.md) (images, notices, chart, release). Capability-map cross-cutting decision 2 is replaced.

## Objective

Split the product into two independently versioned artifacts, the way a proxy core and its external dashboard
are shipped separately:

- **hostledger-core** — the Rust server: `/api`, `/healthz`, and serving a dashboard **from a directory**.
- **hostledger-dashboard** — the SPA build (static files only), released on its own.

A dashboard-only change releases only the dashboard (e.g. core `1.0.2` with dashboard `1.0.0` is normal).
Both stay in one repository so one PR can change an API and its UI together.

## Current Behavior

- `web/dist/client` is embedded into the binary with rust-embed; the CSP script hashes come from the embedded
  `csp-script-hashes.txt`; the binary refuses to start without them (SPEC-foundation "HTTP surface").
- One version for everything; one image `ghcr.io/cheebun/hostledger` (SPEC-deploy).

## New Behavior

### Layout and names

| Before | After |
|---|---|
| `crates/hostledger/` (package `hostledger`, binary `hostledger`) | `crates/hostledger-core/` (package and binary `hostledger-core`, lib `hostledger_core`) |
| `web/` (package `hostledger`) | `dashboard/` (package `hostledger-dashboard`) |
| image `ghcr.io/cheebun/hostledger` | `ghcr.io/cheebun/hostledger-core` and `ghcr.io/cheebun/hostledger-dashboard` |
| `hostledger version` → `hostledger X.Y.Z` | `hostledger-core version` → `hostledger-core X.Y.Z` |

Unchanged: repository `cheebun/hostledger`, chart `charts/hostledger` (installs both), every `HOSTLEDGER_*`
variable, default DB path `./data/hostledger.db`. Commit scopes gain `core` and `dashboard`.

### Serving the dashboard (core)

- New variable **`HOSTLEDGER_DASHBOARD_DIR`** (default: unset).
- **Unset**: core serves `/api/*` and `/healthz` only. Every other GET/HEAD returns
  `404 text/plain` `UI not configured: set HOSTLEDGER_DASHBOARD_DIR\n`. CSP is `BASE_CSP` unchanged.
- **Set**: at startup the directory must exist and contain `_shell.html` and a valid `csp-script-hashes.txt`
  (same token validation as today); otherwise core **refuses to start** with a message naming the variable and the
  missing file. Hashes are read once at startup — replacing the dashboard needs a restart (documented).
- Request contract (same as today, now from disk): an existing file is served with its MIME type; `/assets/*` gets
  `public, max-age=31536000, immutable`, everything else `no-store`; a path with no file falls back to `_shell.html`
  (`text/html; charset=utf-8`, `no-store`); `csp-script-hashes.txt` is never served (falls back to the shell);
  non-GET/HEAD → `405` with `Allow: GET, HEAD`; `/api` paths never reach the dashboard.
- Implementation uses tower-http `ServeDir` (enable the `fs` feature of the existing `tower-http` dependency,
  approved 2026-12-08); `rust-embed` is removed. `..` traversal is rejected by `ServeDir`; symlinks inside the
  directory are followed — the directory is operator-controlled configuration, not user input.
- `cargo build` no longer needs a web build first.

### Version endpoint (core)

`GET /api/version` → `200 {"name":"hostledger-core","version":"X.Y.Z"}` (`dev` when unversioned), no auth.
The dashboard's compatibility check (banner when the core is incompatible: different major, or different minor
while major is `0`) is specified in `frontend-shell`, not here.

### Versions and release

- release-please manifest with **two packages**, `include-component-in-tag: true`:
  - `crates/hostledger-core` (component `core`, tags `core-vX.Y.Z`): `Cargo.toml` + root `Cargo.lock`
    (via the `cargo-workspace` plugin or `extra-files`, proven by dry run), plus `charts/hostledger/Chart.yaml`
    `version`/`appVersion`.
  - `dashboard` (component `dashboard`, tags `dashboard-vA.B.C`): `dashboard/package.json`.
  - Each package gets its own `CHANGELOG.md`; both may ride in one release PR.
- Core release → image `hostledger-core:X.Y.Z`, chart `X.Y.Z` (OCI + HTTP repo) pinning the core digest and the
  **latest released** dashboard digest.
- Dashboard release → image `hostledger-dashboard:A.B.C` + `hostledger-dashboard-A.B.C.tar.gz` (contents of
  `dist/client`, plus its notices) on the GitHub Release. No chart release (see Open Question 1).

### Images

- **core**: as SPEC-deploy today minus the web stage; notices cover Rust crates only.
- **dashboard**: `busybox` (musl variant, version verified in the task, pinned by digest), files at `/dashboard`,
  `USER 65532:65532`, no entrypoint server. Its only job is to be copied by an init container
  (`cp -R /dashboard/. /target/`). Notices cover the **bundled** web packages only (not build tooling), plus
  busybox's GPL-2.0 notice and source pointer.
- Both 6 platforms; smoke tests split: core without a dashboard (`/` → 404 hint, `/api/version`, `/healthz`), and
  core + dashboard mounted (`/` shell with `'sha256-` CSP).

### Chart

- `dashboard.enabled: true`, `dashboard.image.{repository,tag,digest,pullPolicy}` (digest wins), `dashboard.resources`
  (requests 10m / 16Mi, limit memory 64Mi). An init container (image default command, no args) copies the
  dashboard into an `emptyDir` mounted read-only into core at `/dashboard`; core gets
  `HOSTLEDGER_DASHBOARD_DIR=/dashboard`. Same security context as core.
- The dashboard tag has **no** `appVersion` default (independent version line). Enabled with neither tag nor digest →
  rendering fails with a message; released charts always carry the pin, so this only hits unreleased/local charts.
- `dashboard.enabled: false` → no init container, no env (API only).
- `image.*` becomes `core.image.*`; core `resources` stay top-level.

## Success Criteria

1. Without `HOSTLEDGER_DASHBOARD_DIR`: `/` → 404 hint, `/api/version` → name + version, `/healthz` ok; CSP = `BASE_CSP`.
2. With it: all of today's SPA tests pass against a temp dashboard dir; missing shell or bad hashes → startup error naming
   the variable; `/../Cargo.toml`-style and percent-encoded traversal → never outside the dir; hashes file not served.
3. `cargo build` and `cargo test` work with no `dashboard/dist`; `make run` sets the variable to `dashboard/dist/client`.
4. CI green: rust job, 6 × core image smoke, 6 × dashboard image smoke, chart tests (dashboard on/off), kind install with
   the dashboard served at `/`.
5. release-please dry run: a `fix(dashboard)` commit bumps only the dashboard; a `fix(core)` commit only the core + chart.
6. No `rust-embed` in `Cargo.lock`; no `web/` or `crates/hostledger/` paths left (`git grep`).

What must NOT change: every response header, the `/api` error contract, `/healthz`, CSP strictness (no
`'unsafe-inline'`), DB behaviour, all `HOSTLEDGER_*` names except the one added.

## Boundaries

- **Ask first**: anything beyond `tower-http/fs` in new dependencies; making the dashboard image anything other than busybox.
- **Never**: falling back to a permissive CSP when the hashes file is missing; serving files outside the directory.

## Open Questions

1. ~~Chart on a dashboard-only release~~ — resolved 2026-12-08: **no chart release**. Users may set
   `dashboard.image.tag` themselves; the next core release pins the newest released dashboard.
2. ~~`/api/version` before `auth` exists~~ — resolved 2026-12-08: **public**, also after `auth` lands
   (the dashboard needs it before login).
