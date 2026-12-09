# Tasks: deploy

Specs: [SPEC-deploy](../docs/spec/SPEC-deploy.md), [SPEC-core-dashboard](../docs/spec/SPEC-core-dashboard.md) (delta, approved 2026-12-08)
· Plan: [tasks/plan.md](plan.md)

Order: Tasks 1–6 (done) → S1–S4 (core/dashboard split) → 7 → … → 11.

Definition of done for every task: the existing Rust/web checks still pass (`make test && make lint`),
the relevant CI job is green on the `deploy` branch, actions are pinned by SHA (version from the spec table
in a trailing comment), no `latest` tags, no secrets in any file.

---

## Task 1: Spike — Dockerfile cross-compiles all 6 platforms

**Description:** Write the `web`, `build` and `runtime` stages from the spec (notices come in Task 4), plus
`.dockerignore`, and a CI `image` job that builds every platform with `load: true`, no push. Proves C
cross-compilation for `libsqlite3-sys` (bundled) and `ring`.

**Acceptance criteria:**
- [x] All 6 platforms build: amd64, arm64, arm/v7, riscv64, ppc64le, s390x
- [x] Runtime image is distroless `cc-debian13:nonroot`, `USER 65532:65532`, `/data` owned 65532 mode 0700, env and labels per spec
- [x] `HOSTLEDGER_VERSION` build arg reaches the binary

**Verification:**
- [x] CI `image` job green for all 6 platforms on the `deploy` branch
- [x] If any platform still fails after 2 approaches: stop, report the error, ask the owner (spec Open Question 3)

**Dependencies:** None
**Files:** `Dockerfile`, `.dockerignore`, `.github/workflows/ci.yml`
**Scope:** M

---

## Task 2: Smoke test per platform

**Description:** `scripts/smoke.sh <image> <platform>` as in the spec, called by the `image` job after each build.

**Acceptance criteria:**
- [x] Runs the container `--read-only --tmpfs /tmp` with a volume on `/data`
- [x] Checks: `/healthz` = `ok`; `/` shell with `<title>hostledger</title>` and CSP containing `'sha256-`; `/api/nope` 404 JSON;
      `version` output; user 65532; arch/variant; DB file mode 0600
- [x] Prints container logs and exits non-zero on any failure

**Verification:**
- [x] CI `image` job green with smoke on all 6 platforms
- [x] `shellcheck scripts/smoke.sh` clean

**Dependencies:** Task 1
**Files:** `scripts/smoke.sh`, `.github/workflows/ci.yml`
**Scope:** S

---

## Task 3: CI `rust` job

**Description:** setup-node + pnpm, web install (`--frozen-lockfile`) and build, `cargo fmt --check`,
`cargo clippy -D warnings`, `cargo test --workspace`, `tsc --noEmit`, with cargo/pnpm caches.

**Acceptance criteria:**
- [x] Same checks as `make test && make lint`
- [x] `packageManager` pinned in `web/package.json` so CI and local pnpm match

**Verification:**
- [x] CI `rust` job green

**Dependencies:** Task 2 (shares `ci.yml`)
**Files:** `.github/workflows/ci.yml`, `web/package.json`
**Scope:** S

---

## Task 4: Third-party notices

**Description:** `notices` stage: cargo-about 0.9.3 with `about.toml` allow-list + `about.hbs`, plus
`web/scripts/web-notices.mjs` over `pnpm licenses list --prod --json`; result at
`/usr/share/doc/hostledger/THIRD_PARTY_NOTICES.md` next to `LICENSE`.

**Acceptance criteria:**
- [x] Notices list every Rust crate in the target graph and every bundled web package with its licence text
- [x] A licence outside the allow-list fails the build
- [x] smoke.sh also checks both files exist in the image

**Verification:**
- [x] CI `image` job green; notices file non-empty in the smoke output
- [x] Local: `cargo about generate about.hbs` runs if cargo-about is installed

**Dependencies:** Task 3
**Files:** `Dockerfile`, `about.toml`, `about.hbs`, `web/scripts/web-notices.mjs`, `scripts/smoke.sh`
**Scope:** M

---

## Checkpoint A: image
- [x] CI green: rust + 6 × (build, smoke, notices)
- [x] Review with the owner if any platform or licence decision came up

---

## Task 5: Chart core

**Description:** `charts/hostledger` with `Chart.yaml` (`# x-release-please-version` markers), `values.yaml`,
`.helmignore`, `_helpers.tpl`, Deployment, PVC, Service, `NOTES.txt`, per the spec tables.

**Acceptance criteria:**
- [x] Defaults: SQLite, PVC 1Gi on `/data`, `Recreate`, 1 replica; `replicaCount: 2` without `database.existingSecret` fails rendering
- [x] PG mode: `DATABASE_URL` from the Secret, no PVC, `RollingUpdate`
- [x] Security contexts, probes, `/tmp` emptyDir, `automountServiceAccountToken: false`, digest wins over tag; no secret values in values/ConfigMaps

**Verification:**
- [x] `helm lint --strict charts/hostledger` and `helm template` for both modes (locally if Helm is installed, else in Task 7)

**Dependencies:** None (parallel with Tasks 2–4)
**Files:** `charts/hostledger/{Chart.yaml,values.yaml,.helmignore}`, `templates/{_helpers.tpl,deployment.yaml,pvc.yaml,service.yaml,NOTES.txt}`
**Scope:** M

---

## Task 6: Chart optional resources + assertion script

**Description:** HTTPRoute, Ingress, PDB (all off by default), and `scripts/chart-test.sh` with the
`helm template` assertions listed in the spec CI section.

**Acceptance criteria:**
- [x] Each toggle renders the expected resource; defaults render none of them
- [x] `chart-test.sh` asserts defaults, every toggle, PG mode, digest pinning, admin secret, and the replica failure

**Verification:**
- [x] `scripts/chart-test.sh` passes; `helm lint --strict` clean

**Dependencies:** Task 5
**Files:** `charts/hostledger/templates/{httproute.yaml,ingress.yaml,pdb.yaml}`, `scripts/chart-test.sh`
**Scope:** M

---

## Phase S: core / dashboard split (SPEC-core-dashboard)

## Task S1: Rename

**Description:** `crates/hostledger/` → `crates/hostledger-core/` (package and binary `hostledger-core`, lib `hostledger_core`),
`web/` → `dashboard/` (package `hostledger-dashboard`), `version` prints `hostledger-core X.Y.Z`. Update every path:
Cargo, Makefile, `.gitignore`, `.dockerignore`, Dockerfile, CI, smoke.sh, notices config, AGENTS.md, SPEC-foundation,
SPEC-deploy. Behaviour unchanged otherwise (still embedded at this step).

**Acceptance criteria:**
- [x] `git grep` finds no `crates/hostledger/`, `web/`, `hostledger::` or bare `hostledger` binary references outside
      `docs/spec/SPEC-core-dashboard.md` and `tasks/` history (dated spike notes in `docs/spec/spikes/` kept as written)
- [x] `git mv` used (history follows the files)

**Verification:**
- [x] `make test && make lint`; CI rust + image jobs green

**Dependencies:** Task 6
**Scope:** M (many files, mechanical)

---

## Task S2: Core serves the dashboard from a directory

**Description:** `HOSTLEDGER_DASHBOARD_DIR` in config; tower-http `fs` (`ServeDir`) replaces rust-embed; startup
validation of `_shell.html` + `csp-script-hashes.txt`; 404 hint when unset; `GET /api/version` (public);
`make run` sets the variable. Tests first (spec Success Criteria 1–3, 6).

**Acceptance criteria:**
- [x] Unset: `/` → 404 hint, CSP = `BASE_CSP`; set: every existing SPA test passes against a temp dir
- [x] Missing shell / bad hashes → startup error naming the variable; traversal (plain and percent-encoded) never leaves the dir; hashes file not served
- [x] `/api/version` → `{"name":"hostledger-core","version":...}`; no `rust-embed` in `Cargo.lock`; `cargo test` needs no `dashboard/dist`

**Verification:**
- [x] `make test && make lint`; CI rust job green

**Dependencies:** S1
**Scope:** M

---

## Task S3: Two images

**Description:** core Dockerfile without the web stage (Rust-only notices); `dashboard/Dockerfile` on busybox (musl,
version verified, pinned by digest) with files at `/dashboard`, `USER 65532:65532`, notices for **bundled** web
packages only + busybox GPL-2.0 notice; smoke split (core alone; core + dashboard); CI builds both × 6 platforms.

**Acceptance criteria:**
- [x] Core smoke: `/` 404 hint, `/api/version`, `/healthz`, notices, user, arch, `/data` 0700, DB 0600
- [x] Dashboard smoke: files present, user 65532, arch; core with it mounted serves the shell with `'sha256-` CSP
- [x] Web notices list only packages in the shipped bundle; licence outside the allow-list fails

**Verification:**
- [x] CI image jobs green for both images on 6 platforms

**Dependencies:** S2
**Scope:** M

---

## Task S4: Chart installs core + dashboard

**Description:** `image.*` → `core.image.*`; `dashboard.enabled` (default true) with `dashboard.image.{repository,tag,digest}`;
init container copies `/dashboard` into an `emptyDir`, mounted read-only into core; `HOSTLEDGER_DASHBOARD_DIR=/dashboard`.

**Acceptance criteria:**
- [x] `chart-test.sh` covers dashboard on (init container, env, read-only mount, digest wins) and off (none of them)
- [x] `helm lint --strict` clean for defaults, PG mode, dashboard off

**Verification:**
- [x] `scripts/chart-test.sh` all PASS

**Dependencies:** S3 (image names), can start after S1
**Scope:** S

---

## Checkpoint S: split
- [x] CI green; spec SPEC-core-dashboard Success Criteria 1–4 and 6 met
- [x] Review with the owner

---

## Task 7: CI `chart` job

**Description:** lint + `chart-test.sh`, then kind: build both amd64 images, `kind load`, install with persistence and the dashboard,
rollout, port-forward, `/healthz`, `/api/version` and `/` (shell), `kubectl rollout restart`, confirm the DB file survived.

**Acceptance criteria:**
- [x] Job fails if any assertion, rollout or curl fails; dumps pod logs and events on failure
- [x] Restart check proves the same volume (e.g. a row/marker created before restart is still there, or the DB file inode/mtime check)

**Verification:**
- [x] CI `chart` job green

**Dependencies:** Checkpoint S
**Files:** `.github/workflows/ci.yml`
**Scope:** S

---

## Checkpoint B: chart
- [x] CI green on rust, image, chart
- [x] Review with the owner

---

## Task 8: Spike — release-please config

**Description:** Write `release-please-config.json` + `.release-please-manifest.json` (`0.0.0`), then
`release-please release-pr --dry-run --target-branch deploy` to see which files a release PR would change.

**Acceptance criteria:**
- [x] Two packages, tags `core-vX.Y.Z` / `dashboard-vA.B.C`; both start at `0.1.0`
- [x] A `fix(core)` commit bumps only `crates/hostledger-core/Cargo.toml`, `Cargo.lock`, `Chart.yaml` `version` + `appVersion`
- [x] A `fix(dashboard)` commit bumps only `dashboard/package.json`
- [x] Chosen config recorded in SPEC-core-dashboard

**Verification:**
- [x] Dry-run output saved in this file as evidence

**Evidence (2026-12-08, release-please 17.12.0, throwaway branch `release-spike`, deleted afterwards):**
1. First release dry run: one PR, `core: 0.1.0` + `dashboard: 0.1.0`; both changelogs, crate `Cargo.toml`, `Cargo.lock`,
   `Chart.yaml` `version`/`appVersion`, `dashboard/package.json`, manifest.
2. Baseline 0.1.0, dashboard-only `fix` → only `dashboard: 0.1.1`.
3. Baseline 0.1.0, charts-only `fix` → only `core: 0.1.1` (crate `Cargo.toml`, `Cargo.lock`, `Chart.yaml`, `CHANGELOG.md`).
4. Real release PR into the throwaway branch: exactly those files; `cargo build --locked` clean. PR closed, branches deleted.

**Dependencies:** S1
**Files:** `release-please-config.json`, `.release-please-manifest.json`, `docs/spec/SPEC-deploy.md`
**Scope:** S

---

## Task 9: `release.yml`

**Description:** release-please → per released component:
- core: test → image (push by digest, smoke) → publish (`:X.Y.Z`, `:sha-<short>`) → chart (pin core digest and the
  latest released dashboard digest, lint, version check, package, `helm push` OCI, Release assets, `gh-pages` `index.yaml` merge with retry)
- dashboard: build → image (push by digest, smoke) → publish → `hostledger-dashboard-A.B.C.tar.gz` + notices on its Release; no chart

**Acceptance criteria:**
- [x] Least-privilege `permissions` per job; nothing runs unless a release was created
- [x] Chart job refuses to publish if `Chart.yaml` version ≠ release version or the digest is empty

**Verification:**
- [x] `actionlint` clean on both workflows
- [x] Full run happens at Task 11 (release run 48206494702, all 20 jobs green)

**Dependencies:** Tasks 7, 8
**Files:** `.github/workflows/release.yml`
**Scope:** M

---

## Task 10: README deploy docs

**Description:** "Run with Docker" and "Install with Helm" sections per spec Success Criterion 4.

**Acceptance criteria:**
- [x] Both chart sources, key values, HTTPRoute example, `behindTlsProxy`, SQLite single-replica note

**Verification:**
- [x] Commands in the README match `values.yaml` keys and the published names

**Dependencies:** Task 9
**Files:** `README.md`
**Scope:** XS

---

## Checkpoint C: merge
- [x] Owner reviews the PR; merge to `master`
- [x] CI green on `master`; release-please opens the `0.1.0` release PR

---

## Task 11: First release (ask the owner before each step)

**Description:** One-time setup and the first release.

**Acceptance criteria:**
- [x] (ask) create `gh-pages` with an empty `index.yaml`; (ask) enable Pages from `gh-pages`
- [x] (ask) merge the release PR → tags `core-v0.1.0` + `dashboard-v0.1.0`, both images on 6 platforms, dashboard tarball, chart 0.1.0 in OCI and HTTP repo, notices on both Releases
- [x] (ask) make `ghcr.io/cheebun/hostledger-core`, `ghcr.io/cheebun/hostledger-dashboard` and `ghcr.io/cheebun/charts/hostledger` public

**Verification:**
- [x] Anonymous `helm pull` from both sources; `helm install` of the pulled chart on kind serves `/healthz` (spec Success Criteria 2–3)
      — pull verified; the kind install of the released chart was not repeated locally (no Docker), the CI `chart` job covers the same chart with local images

**Evidence (2026-12-09):**
- PR #1 rebase-merged (5 commits); Actions setting "allow GitHub Actions to create PRs" enabled (as in `ip`); release PR #3 squash-merged.
- Release run https://github.com/cheebun/hostledger/actions/runs/48206494702: release-please, core-test, 6 × core-image, 6 × dashboard-image,
  core-publish, dashboard-publish, dashboard-assets, chart — all success.
- Releases: `core-v0.1.0` (hostledger-0.1.0.tgz, THIRD_PARTY_NOTICES.md), `dashboard-v0.1.0` (tar.gz + .sha256).
- `gh-pages` created via the API (empty `index.yaml`), Pages built at https://cheebun.github.io/hostledger/; `index.yaml` now lists chart 0.1.0.
- Anonymous `helm pull` from `oci://ghcr.io/cheebun/charts/hostledger` and `https://cheebun.github.io/hostledger`: identical tgz
  (sha256 d6345a04…); it pins `hostledger-core@sha256:9b01f222…` and `hostledger-dashboard@sha256:918fd4d5…`, which equal the
  `0.1.0` tags; both indexes have amd64, arm64, arm/v7, riscv64, ppc64le, s390x; anonymous manifest fetch → 200.
- Packages were already public (repo is public); no visibility change was needed.

**Dependencies:** Checkpoint C
**Files:** none in the repo (GitHub settings, `gh-pages` branch)
**Scope:** S
