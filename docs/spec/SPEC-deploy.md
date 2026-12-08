# Spec: deploy — V1

Paths updated for the rename in SPEC-core-dashboard (2026-12-08).

Status: approved 2026-12-08 (Open Question 2 resolved as recommended)
Module: `deploy` ([capability map](capability-map.md)), pulled forward to run right after `foundation`
so every later module ships through CI, the image and a real cluster install from day one.

## Objective

Anyone (first of all the owner) can run hostledger from a multi-arch container image or install it
on Kubernetes with Helm, from either an OCI registry or a classic Helm HTTP repository. Image and chart
are released together, with one version, from one merged release PR.

```bash
helm install hostledger oci://ghcr.io/cheebun/charts/hostledger --version X.Y.Z
# or
helm repo add hostledger https://cheebun.github.io/hostledger
helm install hostledger hostledger/hostledger --version X.Y.Z
```

The layout follows the owner's `ip` project (Dockerfile cross-compilation, smoke script,
release-please, dual-format chart publishing, kind install test). Differences that come from hostledger:
a web build stage, C dependencies (bundled SQLite, `ring`), persistent storage, secrets, third-party notices.

## Tech Stack

Versions verified 2026-12-08 (GitHub `releases/latest`, Docker Hub, crates.io, npm). Actions are pinned
by commit SHA when the workflows are written.

| Item | Version |
|---|---|
| Builder image | `rust:1.100.1-slim-trixie` (matches `rust-toolchain.toml`) (amd64, arm64, arm/v7, riscv64, ppc64le, s390x) |
| Web build image | `node:26.14.0-trixie-slim`, run on `$BUILDPLATFORM` only (no arm/v7 or riscv64 images needed) |
| Runtime image (core) | `gcr.io/distroless/cc-debian13:nonroot` (same glibc as the builder) |
| Dashboard image base | `busybox:1.36.1-musl`, pinned by index digest. busybox.net marks 1.37.0 and 1.38.0 "unstable"; 1.36.1 is the newest stable release, and its `-musl` image has all six platforms (verified 2026-12-08) |
| pnpm | 12.26.0, pinned by `dashboard/package.json` `packageManager` (pnpm 12 also records it in `pnpm-lock.yaml`). Node 26 ships no corepack, so the image installs it with `npm install -g pnpm@12.26.0` and CI with pnpm/action-setup |
| cargo-about (third-party notices) | 0.9.3 (2026-10-26); the binary needs `--features cli` at install |
| Helm | v4.3.3 (2026-12-06) |
| kind / node image | v0.33.0 / `kindest/node:v1.37.0` |
| release-please-action | v5.0.0 |
| actions/checkout | v7.0.1 |
| actions/setup-node / pnpm/action-setup | v7.2.0 / v6.1.1 |
| docker/setup-qemu / setup-buildx / login / build-push | v4.4.0 / v4.4.1 / v4.8.0 / v7.4.0 |
| actions/upload-artifact / download-artifact | v7.0.2 / v8.0.2 |
| azure/setup-helm / helm/kind-action | v5.1.0 / v1.15.2 |

## Container images

Two images, both for the six platforms, both `USER 65532:65532`, OCI labels title, source, licenses=MIT, version,
revision. Tags: `X.Y.Z` and `sha-<short>` only. **Never `latest`.**

Platforms: `linux/amd64`, `linux/arm64`, `linux/arm/v7`, `linux/riscv64`, `linux/ppc64le`, `linux/s390x`.

### Core: `Dockerfile` → `ghcr.io/cheebun/hostledger-core`

1. **notices** (`$BUILDPLATFORM`, rust): `cargo about generate --fail about.hbs` (Markdown) over the Rust graph of
   the six image targets, normal dependencies only, the private `hostledger-core` crate skipped (its own `LICENSE` ships
   next to the notices) → `THIRD_PARTY_NOTICES.md`.
2. **build** (`$BUILDPLATFORM`, rust): cross-compile for `$TARGETPLATFORM` like `ip`, plus C:
   install `gcc-<triple>` + `libc6-dev-<arch>-cross` and set `CC_<target>`, `AR_<target>`,
   `CARGO_TARGET_<TARGET>_LINKER` so `libsqlite3-sys` (bundled) and `ring` compile.
   `cargo build --release --locked --target <t>` with `HOSTLEDGER_VERSION` from a build arg.
   Registry and `target/` are cache mounts.
3. **runtime** (`distroless/cc-debian13:nonroot`):
   - `/usr/local/bin/hostledger-core`; `/usr/share/doc/hostledger-core/{LICENSE,THIRD_PARTY_NOTICES.md}`
   - `/data` created owned by `65532:65532`, mode `0700` (copied as an entry of a staging root: `COPY dir /data`
     would create the target directory `0755`); `USER 65532:65532`; `EXPOSE 8080`
   - `ENV HOSTLEDGER_ADDR=[::]:8080 DATABASE_URL=sqlite:///data/hostledger.db`
   - `ENTRYPOINT ["/usr/local/bin/hostledger-core"]`

### Dashboard: `Dockerfile.dashboard` → `ghcr.io/cheebun/hostledger-dashboard`

1. **web** (`--platform=$BUILDPLATFORM`, node): `pnpm install --frozen-lockfile`, `pnpm build`
   → `dashboard/dist/client` (shell, assets, `csp-script-hashes.txt`). Platform-independent output.
   The build runs with `NODE_OPTIONS=--dns-result-order=ipv4first`: prerender fetches its own preview server on
   `localhost`, and in the BuildKit sandbox the listener and the fetch resolved it to different loopback families
   (ECONNREFUSED on 127.0.0.1). The CI `rust` job builds on the runner host and does not need it.
   Notices cover the **bundled** packages only: a small plugin in `dashboard/vite.config.ts` writes
   `dashboard/dist/meta/bundled-packages.json` (package names of every `node_modules` module in the client build's
   module graph; outside `dist/client`, so never shipped or served). `dashboard/scripts/web-notices.mjs` keeps only
   those packages from `pnpm licenses list --prod --json` (licence text from each package's LICENSE/COPYING file) and
   fails if a bundled package is missing from that list. The same stage writes `BUSYBOX.md` (GPL-2.0, the exact
   busybox version, source at https://busybox.net/downloads/).
2. **final** (`busybox:<version>-musl@sha256:<index digest>`, no RUN, so no emulation at build time):
   - `/dashboard` (the contents of `dist/client`, owned by root, world-readable)
   - `/usr/share/doc/hostledger-dashboard/{LICENSE,THIRD_PARTY_NOTICES.md,BUSYBOX.md}`
   - `/target` owned by `65532:65532` (a fresh Docker volume mounted there inherits the owner)
   - no server: `CMD ["cp","-R","/dashboard/.","/target/"]`, so an init container runs it with no arguments.

### Licence allow-list

One `about.toml` `accepted` list, read by both cargo-about and `web-notices.mjs`, makes either build **fail** on any
licence not on it. It holds only what the shipped code needs: MIT (most crates, every bundled web package),
Apache-2.0 (ring, ryu, sync_wrapper), ISC (ring, rustls-webpki, untrusted), BSD-3-Clause (matchit, subtle),
Zlib (foldhash), Unicode-3.0 (icu_*, unicode-ident, zerovec, ...), CDLA-Permissive-2.0 (webpki-roots).

`.dockerignore` (shared by both Dockerfiles): `target`, `.git`, `.github`, `dashboard/node_modules`, `dashboard/dist`,
`docs`, `tasks`, `data`, `.env*` (except `.env.example`), `*.db*`, `legacy-go`.

### `scripts/smoke.sh <core-image> <platform> [version]` (run per platform, QEMU for foreign ones)

Core alone. Container run with `--read-only --tmpfs /tmp`, a named volume on `/data` (removed afterwards) and 8080
published on a random `127.0.0.1` port; `/healthz` gets up to 120 s. Then:
`/healthz` = `ok`; `/` = 404 `UI not configured` hint with the base CSP (no `sha256`); `/api/version` = JSON name +
version; `/api/nope` = 404 JSON `error`; `docker run … version` prints `hostledger-core X.Y.Z` (only the `hostledger-core `
prefix without the version argument); image user is `65532:65532`; image arch/variant match the platform;
`/data` is `0700` owned by `65532:65532` and the DB file is `0600` (read from `docker cp` tar output, distroless has
no shell); `/usr/share/doc/hostledger-core/{LICENSE,THIRD_PARTY_NOTICES.md}` are non-empty. Logs are printed on failure.

### `scripts/smoke-dashboard.sh <dashboard-image> <core-image> <platform>`

Dashboard image user `65532:65532`, arch/variant match; `LICENSE`, `THIRD_PARTY_NOTICES.md`, `BUSYBOX.md` non-empty;
`/dashboard` has `_shell.html` and `csp-script-hashes.txt`. Then as the chart does: the dashboard's default command
fills a named volume at `/target`; core runs `--read-only --tmpfs /tmp` with a `/data` volume and that volume at
`/dashboard:ro`, `HOSTLEDGER_DASHBOARD_DIR=/dashboard`: `/` returns the shell (`<title>hostledger</title>`) with a CSP
containing `'sha256-`; an `/assets/…` file referenced by the shell is 200 with `public, max-age=31536000, immutable`;
`/csp-script-hashes.txt` does not return the hashes. Logs are printed and volumes removed on exit.

## Helm chart (`charts/hostledger/`, `apiVersion: v2`)

| Resource | Default | Notes |
|---|---|---|
| Deployment | on | Core image `ghcr.io/cheebun/hostledger-core`, pinned by `core.image.digest` at release (wins over `core.image.tag`, which defaults to `appVersion`); dashboard init container per [SPEC-core-dashboard](SPEC-core-dashboard.md) "Chart". Port 8080. `startupProbe` (allows ~2 min for migrations), liveness/readiness `GET /healthz`. Pod/container security exactly as `ip` (non-root 65532, read-only root FS, drop ALL, no privilege escalation, RuntimeDefault seccomp) plus `fsGroup: 65532`, `fsGroupChangePolicy: OnRootMismatch`, an `emptyDir` on `/tmp`. `automountServiceAccountToken: false`. |
| PersistentVolumeClaim | on (SQLite mode) | `persistence.size: 1Gi`, `storageClass`, `accessModes: [ReadWriteOnce]`, `existingClaim`, `annotations`; mounted at `/data`. Off when `database.existingSecret` is set. Comment: don't put SQLite on NFS-like storage. |
| Service | on | port 80 → 8080, `ipFamilyPolicy: PreferDualStack`, `type` configurable. |
| HTTPRoute | off | `gateway.networking.k8s.io/v1`, Standard fields only, `parentRefs`, `hostnames`. |
| Ingress | off | `networking.k8s.io/v1`, `className`, hosts, TLS. |
| PodDisruptionBudget | off | `minAvailable: 1`; only meaningful with PostgreSQL and `replicaCount > 1`. |

Storage modes:

- **SQLite (default)**: `replicaCount` must be 1 — the chart `fail`s rendering otherwise — and the Deployment
  strategy is `Recreate` (two pods must never open the same file).
- **PostgreSQL**: `database.existingSecret` names a Secret whose key `database.existingSecretKey` (default `url`)
  holds `DATABASE_URL`. Then any `replicaCount`, `RollingUpdate`, no PVC. (PostgreSQL itself is verified at
  cluster deployment; the chart path is rendered and linted in CI but not installed.)

Values (beyond the usual `nameOverride`, `resources`, `nodeSelector`, `tolerations`, `affinity`, `podAnnotations`,
`podLabels`):

| Value | Default | Maps to |
|---|---|---|
| `behindTlsProxy` | `false` | `HOSTLEDGER_BEHIND_TLS_PROXY`; comment: set `true` behind a TLS Ingress/Gateway (Secure cookies, HSTS) |
| `admin.email` | `admin@localhost` | `HOSTLEDGER_ADMIN_EMAIL` |
| `admin.existingSecret` / `admin.existingSecretKey` | `""` / `password` | `HOSTLEDGER_ADMIN_PASSWORD` from a Secret (first run only). Empty: the app generates one and logs it once. The chart never puts a password in values or a ConfigMap. |
| `logLevel` | `info` | `RUST_LOG` |
| `extraEnv` | `[]` | appended env entries |

`resources` default: requests `10m` / `32Mi`, limit memory `128Mi` (to be tuned once real modules exist).
`NOTES.txt`: how to reach the service, where the first-run admin password appears, SQLite single-replica note.
No HPA, ServiceMonitor, NetworkPolicy.

## Versioning and release

- release-please (manifest mode), one package, tags `vX.Y.Z` without component. One release PR bumps **every
  version carrier**: `crates/hostledger-core/Cargo.toml`, `Cargo.lock`, `dashboard/package.json`, `charts/hostledger/Chart.yaml`
  (`version` and `appVersion`, via `# x-release-please-version` markers), `CHANGELOG.md`. After the bump,
  `cargo build --locked` must pass on the release commit. The exact release-please config for a Cargo
  **workspace** with the crate under `crates/` is verified in the first task (see Open Questions).
- Manifest starts at `0.0.0`; the first `feat` makes **0.1.0**.
- `release.yml` (push to `master`): `release-please` → if released: `test` (fmt, clippy, web build, cargo test,
  on the tag) → `image` (6-platform matrix, push by digest, smoke) → `publish` (manifest list `:X.Y.Z` +
  `:sha-<short>`, outputs index digest) → `chart` (write the core digest into `core.image.digest` and the latest released dashboard tag + digest into `dashboard.image.*`, `helm lint`, check
  `Chart.yaml` version = release, `helm package`, `helm push` to `oci://ghcr.io/cheebun/charts`, upload the
  `.tgz` and `THIRD_PARTY_NOTICES.md` to the GitHub Release, merge `index.yaml` on `gh-pages` with release-download
  URLs, retry on push races). Least-privilege `permissions` per job, as in `ip`.

## CI (`ci.yml`, push and PR)

- `rust`: pnpm/action-setup (version from `packageManager`) + setup-node (Node from `mise.toml`, pnpm store cache), `pnpm --dir dashboard install --frozen-lockfile && pnpm --dir dashboard build`,
  `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`,
  `pnpm --dir dashboard exec tsc --noEmit`. No cargo cache, as in `ip`.
- `image`: 6-platform matrix build of the core image (`load`, no push), `scripts/smoke.sh`; GHA cache per image and platform.
- `dashboard-image`: 6-platform matrix; builds the dashboard and core images for that platform (`load`; core reads
  the `image` job's cache), `scripts/smoke-dashboard.sh`.
- `chart`: `helm lint` + `--strict`; `helm template` assertions for defaults (Deployment, PVC, Recreate, no HTTPRoute/
  Ingress/PDB, `sqlite:///data/` URL), each toggle (HTTPRoute, Ingress, PDB, LoadBalancer, digest pinning,
  admin secret, PostgreSQL mode: no PVC, `RollingUpdate`, `DATABASE_URL` from the Secret), and that SQLite +
  `replicaCount=2` **fails** to render; kind install of the CI image (`kind load`) with persistence on the
  default StorageClass, rollout, `port-forward`, `/healthz` = `ok`, `/` serves the shell; then
  `kubectl rollout restart` and check the pod comes back on the same volume (DB file survives).

## Commands

```bash
docker buildx build --platform linux/amd64 --load -t hostledger-core:dev .
docker buildx build --platform linux/amd64 --load -t hostledger-dashboard:dev -f Dockerfile.dashboard .
scripts/smoke.sh hostledger-core:dev linux/amd64
scripts/smoke-dashboard.sh hostledger-dashboard:dev hostledger-core:dev linux/amd64
helm lint charts/hostledger && helm template t charts/hostledger
```

(No Docker locally: image and kind checks run in GitHub Actions; `helm lint`/`template` run locally if Helm is installed.)

## Project Structure (additions)

```
Dockerfile  Dockerfile.dashboard  .dockerignore  about.toml  about.hbs
scripts/smoke.sh  scripts/smoke-dashboard.sh  dashboard/scripts/web-notices.mjs
charts/hostledger/{Chart.yaml,values.yaml,.helmignore,templates/*}
.github/workflows/{ci.yml,release.yml}
release-please-config.json  .release-please-manifest.json  CHANGELOG.md (created by release-please)
```

## Testing Strategy

Everything in CI section above; plus locally: `helm template` assertions as a script
(`scripts/chart-test.sh`) so CI and developers run the same checks.

## Boundaries

- **Always**: image and chart share one version; chart pins the image by digest; actions pinned by SHA; no `latest`.
- **Ask first**: creating the `gh-pages` branch, enabling Pages, making `ghcr.io/cheebun/hostledger-core`, `ghcr.io/cheebun/hostledger-dashboard` and
  `ghcr.io/cheebun/charts/hostledger` public, merging the first release PR.
- **Never**: secrets in values, ConfigMaps or images; a second tag scheme for the chart; releasing without a merged release PR.

## Success Criteria

1. CI green on `master`: rust, 6-platform core and dashboard images + smoke, chart lint/template/kind (incl. restart keeps data).
2. A release PR bumps all version carriers; after merge: tag `v0.1.0`, image `ghcr.io/cheebun/hostledger-core:0.1.0`
   (6 platforms), chart at `oci://ghcr.io/cheebun/charts/hostledger:0.1.0` and in `https://cheebun.github.io/hostledger/index.yaml`,
   both pinning the `0.1.0` image digest; `THIRD_PARTY_NOTICES.md` in the image and on the Release.
3. Anonymous `helm pull` works from both sources; `helm install` of the pulled chart on kind serves `/healthz`.
4. README gains "Run with Docker" and "Install with Helm" sections (both chart sources, key values, HTTPRoute example,
   `behindTlsProxy`, SQLite single-replica note).

## Out of Scope (Deferred)

- PostgreSQL install test (deferred with PostgreSQL; chart path linted only)
- systemd unit (dropped); fail2ban filter (moved to `auth`)
- Chart signing/provenance, Artifact Hub, HPA, ServiceMonitor, NetworkPolicy, backups/VolumeSnapshots

## Open Questions

1. **release-please and the Cargo workspace**: `release-type: rust` at `.` vs. `simple` + `extra-files`
   (TOML/JSON updaters) — must bump the member crate *and* `Cargo.lock` so `--locked` builds pass. First task proves it
   on a throwaway branch/fork before the real config lands.
2. ~~**systemd / fail2ban**~~ — resolved 2026-12-08: no systemd unit (Docker/Kubernetes is the target);
   the login-failure log line and the fail2ban filter belong to the `auth` module.
3. **Cross-compiling C on 6 targets**: `ring` 0.17.14 and bundled SQLite on riscv64 / ppc64le / s390x are unproven in this
   setup. First image task builds all six; if one target can't build, options are dropping that platform or switching
   the TLS backend for PostgreSQL — to be decided with the owner, not silently.
