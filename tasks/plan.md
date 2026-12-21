# Implementation Plan: extras — Part 1 (IP whois)

Source spec: [docs/spec/SPEC-extras.md](../docs/spec/SPEC-extras.md) (draft 2026-12-21; lead defaults 1–13, owner
decisions pending)
Previous plans (foundation, deploy, frontend-shell, auth, catalogs + pricing, servers Parts 1–2, services Parts 1–2 —
complete; services Part 2 merged as PR #17 and released as 0.8.0 by release PR #18 (cc57492)): see git history of
this file.

## Overview

Part 1 of `extras`: IP whois end to end. In the core, the outbound HTTP code moves out of the rates fetcher into a
shared module, `HOSTLEDGER_WHOIS_URL` joins the config, migration `0007_ip_whois` adds one row per address, a lookup
client talks to ipwho.is (throttle, single flight, cooldown after the source's `429`), and `GET /api/whois` /
`POST /api/whois/lookup` serve it. In the dashboard, the IPs card shared by the three detail pages shows each
address's whois line and a Look up / Refresh button. Success Criteria 1–6.

Part 2 (DNS records) is not planned here: it waits for owner decision 1 (spec Open Questions).

## Architecture Decisions

- **One branch `extras`, one draft PR**, rebase-merged. Tasks run **sequentially**: they share `src/lib.rs`,
  `src/http/mod.rs`, `strings.ts`, the e2e setup and the matrix (AGENTS.md "Parallel Work").
- **Core first, then dashboard.** Tasks 1–5 core-only, 6–8 dashboard-only, Task E CI-only; no task and no commit
  mixes `crates/` and `dashboard/` (AGENTS.md "Releases"). One commit per task, ticks inside it; `tasks/` and `docs/`
  changes in their own `docs:` commits.
- **Generalise first, behind the rates tests.** Task 1 moves the client builder, retry loop and capped body read from
  `pricing/rates.rs` into `src/outbound.rs` with no behaviour change: `tests/rates.rs` and the rates unit tests run
  unedited and are the guard. A move that needs a rates test changed stops for a decision.
- **Storage keyed by address** (spec lead default 5): `ip_whois.address` is the canonical text `attach` already
  stores, so no change to `attach`, the IP tables or any service repo; the attachment check is one
  `EXISTS … UNION ALL …` over `server_ips`, `domain_ips`, `misc_ips` (constant table names).
- **Lookup state in `AppState`**: one `Arc<extras::whois::Lookup>` holding the client (or `None` when disabled), the
  one-per-second throttle, a `tokio::sync::Mutex` for single flight (`try_lock`, never queued) and the cooldown
  deadline, all from an injectable clock so the tests need no sleeps. Built in `http/mod.rs` next to the rates
  fetcher.
- **Prune in the daily sweep job**: `due_loop` in `pricing/scheduler.rs` also calls `extras::repo::prune` after the
  due sweep; a failed prune is logged and retried the next day.
- **No network in tests.** Rust tests run an axum mock source on an ephemeral port (as `tests/rates.rs`); the e2e
  core gets a Node mock source started by `e2e/start-core.mjs` on loopback (spec lead default 12). Mock addresses are
  public (`1.1.1.1`, `2606:4700::1111`, …) so the core sends them, but only to the mock.
- **e2e budget**: CI runs 4 jobs × 2 eighths; slowest e2e step 3m47s (run 50726825968 at cb39a3d), limit 5 min per
  step. Part 1 adds about 6 whois flows × 2 browsers and no new matrix route (the detail routes gain looked-up IPs),
  estimated +15–30 s on the slowest job. Every dashboard task records the slowest job's e2e step; past ≈ 4.5 min,
  **Task E** (5 jobs × 2 tenths) runs before the next task. No check is narrowed.
- **No new dependencies; no new coss ui component expected.** Any added package stops the task.

## Task List

### Phase 1: Core
- [ ] Task 1: shared outbound client in `src/outbound.rs`; rates uses it; rates tests unedited (S)
- [ ] Task 2: `HOSTLEDGER_WHOIS_URL` config, validator shared with the rates URL (S) — *lead default 2, owner may
      override (open question 2)*
- [ ] Task 3: migration `0007_ip_whois` (SQLite + PG) and `extras::repo` (M)
- [ ] Task 4: `extras::whois` lookup client: classification, URL, parsing, retries, throttle, cooldown (M)
- [ ] Task 5: `/api/whois` routes, `AppState` wiring, daily prune (M)

### Checkpoint A
- [ ] `make test && make lint` green; curl walk-through against a mock source in the PR description

### Phase 2: Dashboard
- [ ] Task 6: whois Zod schemas, query + mutation, line / date formatting (S)
- [ ] Task 7: IPs card rows with whois line and Look up / Refresh; e2e mock source; `whois.spec.ts` (M) — *button
      shown per lead default 2*
- [ ] Task 8: seeded looked-up IPs in the e2e setup; matrix detail routes cover them (S)

### Conditional
- [ ] Task E: CI e2e 4 jobs × eighths → 5 jobs × tenths, when the slowest job passes ≈ 4.5 min (S)

### Checkpoint B
- [ ] Browser QA pass (ego-browser subagent at 1440 / 1024 / 768 / 390 / 320, light + dark) of the IPs card on the
      three detail pages; owner looks

### Checkpoint C
- [ ] CI green with every e2e job within 5 min; Success Criteria 1–6 met and mapped to tests in the spec; spec status
      → "Part 1 implemented"; `HOSTLEDGER_WHOIS_URL` row added to SPEC-foundation's Configuration table
- [ ] Owner review; merge PR (rebase); release (core 0.9.0, dashboard 0.9.0 expected)

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Moving the outbound code changes the rates fetch (timeouts, retries, messages) | High | Task 1 behaviour-free behind unedited `tests/rates.rs` and rates unit tests |
| A test or e2e run reaches ipwho.is | High | Rust tests build `Lookup` with the mock URL only; the e2e core always points at the Node mock; the mock counts requests |
| Private or unattached addresses sent to the source | High | Classification table with a test per range; attachment check before the throttle; `422` tests prove the mock saw no request |
| Owner reverses lead default 2 (whois off by default) | Low | Only the default in Task 2 and the card's enabled path in Task 7 change |
| Throttle / cooldown tests flaky through real time | Med | Injectable clock in `Lookup`; no sleeps in tests |
| Source `429` locks lookups out for up to 24 h | Med | Cooldown honours `Retry-After` capped at 24 h; `429` locally with the remaining seconds; card shows "Try again in …" |
| Long organisation names or IPv6 overflow the card at 320 px | Med | 200-character cap; `wrap-anywhere`; matrix with seeded long values |
| e2e mock and core start order race in CI | Low | `start-core.mjs` awaits the mock's `listening` before spawning the core |
| e2e step passes 5 min | Med | Slowest job recorded per task; Task E at ≈ 4.5 min |

## Open Questions

- Owner decision 1 (what "DNS records" means) blocks Part 2 only. Open question 2 (whois on by default) is a lead
  default the owner may override; Tasks 2 and 7 carry the mark.
