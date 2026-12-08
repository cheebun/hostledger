# Implementation Plan: deploy

Source specs: [docs/spec/SPEC-deploy.md](../docs/spec/SPEC-deploy.md) and the delta
[docs/spec/SPEC-core-dashboard.md](../docs/spec/SPEC-core-dashboard.md) (approved 2026-12-08)
Previous plan (foundation, complete): see git history of this file before 2026-12-08's deploy plan.

## Overview

Ship hostledger as a 6-platform container image and a Helm chart published to both an OCI registry and a
Helm HTTP repository, with CI on every push/PR and release-please cutting one shared version. Modelled on
the owner's `ip` project; new parts are the web build stage, C cross-compilation (bundled SQLite, `ring`),
third-party notices, persistent storage and secrets in the chart.

## Architecture Decisions

- **Work on a `deploy` branch with a PR to `master`.** CI is the only place Docker, QEMU and kind run (no Docker
  locally), so every image/chart task is verified by pushing the branch and reading the workflow run.
  Pushing this branch and opening the PR are part of the approved spec work; merging to `master` waits for
  Checkpoint C.
- **Split before kind and release.** Tasks 7–11 depend on the final artifact shape, so Phase S runs first;
  Tasks 1–6 are reused and adapted inside S1–S4. S1 (rename) runs alone because it touches almost every file.
- **Riskiest first.** Task 1 cross-compiles all 6 targets before anything else is built on the Dockerfile.
- **One owner per file.** `Dockerfile` and `.github/workflows/ci.yml` are shared across tasks, so the tasks that
  touch them run sequentially. Chart tasks (5–6) touch only `charts/` and `scripts/chart-test.sh` and can run
  in parallel with Tasks 2–4.
- **release-please is proven with `--dry-run` before it lands.** The CLI dry run against the `deploy` branch
  shows exactly which files a release PR would bump, with no side effects on the repo.
- **Admin password in the chart** comes only from `admin.existingSecret`. The "app generates one and logs it once"
  behaviour belongs to `auth` (not built yet); `NOTES.txt` describes it as such and is revisited in `auth`.

## Task List

### Phase 1: Image
- [ ] Task 1: Spike — Dockerfile cross-compiles all 6 platforms (CI build only)
- [ ] Task 2: `scripts/smoke.sh` run per platform in CI
- [ ] Task 3: CI `rust` job
- [ ] Task 4: Third-party notices in the image

### Checkpoint A: image
- [ ] CI green: rust job + 6 platforms build and smoke, notices present

### Phase 2: Chart
- [ ] Task 5: Chart core (Deployment, PVC, Service, SQLite/PG modes)
- [ ] Task 6: Chart optional resources + `scripts/chart-test.sh`
- [ ] Task 7: CI `chart` job with kind install and restart-keeps-data

### Phase S: core / dashboard split (inserted 2026-12-08, before Task 7)
- [ ] Task S1: Rename to hostledger-core / dashboard
- [ ] Task S2: Core serves the dashboard from `HOSTLEDGER_DASHBOARD_DIR`; `/api/version`
- [ ] Task S3: Two images (core, busybox dashboard), split smoke and notices
- [ ] Task S4: Chart installs both (init container)

### Checkpoint S: split
- [ ] CI green, owner review

### Checkpoint B: chart
- [ ] CI green on all three jobs

### Phase 3: Release
- [ ] Task 8: Spike — release-please config proven by dry run
- [ ] Task 9: `release.yml` (image push, manifest, chart OCI + HTTP)
- [ ] Task 10: README "Run with Docker" / "Install with Helm"

### Checkpoint C: merge
- [ ] Human review, merge PR to `master`, CI green on `master`, release PR opened by release-please

### Phase 4: First release (every step asks first)
- [ ] Task 11: gh-pages, Pages, first release 0.1.0, package visibility, pull-and-install check

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| `ring` / bundled SQLite fail to cross-compile on riscv64, ppc64le or s390x | High | Task 1 first; if a target fails after 2 attempts, stop and ask (drop the platform, or change the PG TLS backend) |
| QEMU smoke runs are slow (riscv64, s390x) | Med | Matrix per platform, `timeout-minutes`, cache mounts; smoke checks are a few curls |
| release-please does not bump `Cargo.lock` for a member crate under `crates/` | High | Task 8 dry run; fall back to `simple` + `extra-files` (TOML updater on `Cargo.lock` jsonpath) |
| cargo-about finds a licence not on the allow-list | Low | Build fails loudly; add the licence to the list only after checking it is permissive, and say so in the PR |
| SQLite on network storage in someone's cluster | Med | values comment + NOTES warning; single replica + `Recreate` enforced by the chart |
| `fsGroup` with some CSI drivers doesn't chown the volume | Low | kind test covers default StorageClass; `fsGroupChangePolicy: OnRootMismatch` documented |

## Open Questions

- None blocking. Spec Open Questions 1 and 3 are answered by Tasks 8 and 1; any decision they force goes back to the owner.
