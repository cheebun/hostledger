# Spike: TanStack Start SPA shell vs. a strict CSP

Date: 2026-12-08. Task 2 in `tasks/todo.md`, Open Question 1 in `SPEC-foundation.md`.

## Conclusion: (b), with one caveat. Use a build-time sha256 hash, computed from the shipped artifact

- The shell has **3 inline `<script>`s** (no inline `<style>`, no `style=` attributes). Under the base CSP as-is,
  Chrome blocks all three. The page stays blank and throws `Cannot set properties of undefined (setting 't')`.
- With `'sha256-…'` tokens for those three scripts added to `script-src`, there are **zero CSP violations**. `/` renders
  `hostledger` and `/foo` renders the router's "Not Found".
- **The caveat:** one of the three scripts (the dehydration payload) is **not byte-stable across builds**. It embeds
  `u:<Date.now()>` (the root match `updatedAt` at prerender time) and the hashed asset filenames. Its hash
  changes on **every** build, even with no code change. The content is fixed for a given artifact (the shell is
  prerendered once and is not per-request), so a hash works. It just can't be hardcoded or committed.
  The CSP hashes must be derived from the exact `_shell.html` that gets embedded:
  - in `build.rs` / at startup, parse the embedded `_shell.html`, hash every inline `<script>` body
    (UTF-8 bytes between `>` and `</script>`), and build the `script-src` string once. This is now
    `web/scripts/csp-hashes.mjs`; its output matched the hashes Chrome reported byte-for-byte.
  - No nonce is needed. Nothing in the shell varies per request.
- Not CSP-related: every load logs **React error #418** (hydration text mismatch), **also with no CSP header at
  all**, and also with `scrollRestoration` off. React recovers by client-rendering and the page works. That's
  for the frontend-shell module to look into (probably the root `pendingComponent` / shell vs. the matched route).
  It is not a CSP blocker.

## Versions installed (all match the spec table, no deviations)

| Package | Version |
|---|---|
| @tanstack/react-start | 1.170.1 |
| @tanstack/react-router | 1.171.0 |
| (transitive) @tanstack/router-core / router-plugin / start-plugin-core | 1.172.0 / 1.170.1 / 1.173.1 |
| react / react-dom | 19.3.1 |
| vite | 8.4.1 (bundles rolldown 1.3.4) |
| @vitejs/plugin-react | 6.3.1 |
| typescript | 7.0.2 (`tsc --noEmit` passes; it caught an injected type error, so the check isn't vacuous) |
| @types/react / @types/react-dom / @types/node | 19.3.3 / 19.3.0 / 26.6.11 |
| Node / pnpm | 26.14.0 / 12.26.0 |
| playwright (spike only, not in `web/`) | 1.65.2, driving the installed Google Chrome (`channel: 'chrome'`) |

SPA option name verified in the official docs (`docs/start/framework/react/guide/spa-mode.md`):
`tanstackStart({ spa: { enabled: true } })`. Scaffold follows `build-from-scratch.md`.
pnpm 12 printed "Packages awaiting approval: @tanstack/react-router, @tanstack/react-start (skills)". This is harmless and
nothing was approved.

## Build output

`pnpm --dir web build` produces:

```
web/dist/client/_shell.html               <- SPA shell (serve for unknown paths)
web/dist/client/assets/index-<hash>.js    <- 341 kB (110 kB gz)
web/dist/client/assets/routes-<hash>.js
web/dist/server/...                       <- SSR build used only for prerendering; do NOT embed
```

`web/dist/client/` is the dir to embed. No CSS is emitted yet because there are no styles.

## Inline-content inventory (`_shell.html`, scrollRestoration on)

| # | Tag | Source | Content | Stable across builds? |
|---|---|---|---|---|
| 1 | `<script>` | router `scrollRestoration: true` | restores scroll from `sessionStorage` key `tsr-scroll-restoration-v1_3`, then `document.currentScript.remove()` | yes (`sha256-zFML+AEdb/HsbX66VlYzBOqJKNNHs5/WNGYP8JiblyY=`) |
| 2 | `<script data-tsr-stream-part>` | Start SSR dehydration (`router-core/ssr/ssr-server.js`) | `$_TSR` bootstrap + serialized manifest (asset paths) + matches incl. `u:<timestamp>` | **no**: `u:` changes every build, asset paths change with code |
| 3 | `<script>` | stream boundary | `document.currentScript.remove();/*$tsr-stream-boundary*/` | yes (`sha256-REkTQ3mZNdOnZ0xWxlKdqBEAWdIVpJdIT6tm57gvq8Y=`) |
| — | `<script type="module" src="/assets/index-….js">` | entry | external, covered by `'self'` | n/a |

Inline `<style>`: none. `style=` attributes: none. `<link rel="modulepreload">` ×2 (external, `'self'`).
With `scrollRestoration` off, #1 disappears and #2 and #3 remain (`_shell.no-scroll-restoration.html`), so the
dehydration script can't be avoided.

## Two-build diff

Build 1 and build 2 (no source change, ~25 s apart) differ only in script #2:

```
< u:1796705071997
> u:1796705097026
```

The files are identical after normalising `u:\d+`. Asset filenames were identical across the two builds. A third build
gave a third hash for #2 (`sha256-4IrLkSsXDjEaeQZ1qIwBU7RYDFWxfe1kSxUSVN0AXgM=`).

## Browser results (Chrome via Playwright, `/` and `/foo`)

| Run | CSP | Result |
|---|---|---|
| A | base CSP as-is | 3× `script-src-elem` violations (inline) per page, blank page, 2× `pageerror` |
| B | base CSP + the 3 `'sha256-…'` tokens of this build | **0 CSP violations**, `/` → `<h1>hostledger</h1>`, `/foo` → "Not Found"; 1× React #418 |
| C | no CSP header | same as B (React #418 present). Shows #418 isn't caused by CSP |
| D | scrollRestoration off + its 2 hashes | 0 CSP violations, renders, React #418 |

Base CSP used, with `<hashes>` appended to `script-src` in B/D:
`default-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; script-src 'self' <hashes>; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'`

## Commands

```sh
pnpm --dir web build                                   # twice, comparing _shell.html
node web/scripts/csp-hashes.mjs                        # inline-script CSP tokens
```

The browser runs used a throwaway static server (base CSP, optional extra `script-src` tokens,
shell fallback) and a Playwright checker that counted CSP violations; both were removed after
the spike, since `crates/hostledger/tests/spa.rs` now covers the same checks.
