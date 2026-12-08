// Post-build step: writes dist/client/csp-script-hashes.txt, one 'sha256-…' CSP token per inline
// <script> in the SPA shell. The Rust server embeds dist/client/ and appends these tokens to script-src
// (crates/hostledger-core/src/http/spa.rs). The shell's dehydration script changes on every build, so the
// hashes must come from this exact artifact and can never be hardcoded.
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const dir = new URL('../dist/client/', import.meta.url)
const shell = new URL('_shell.html', dir)
const out = new URL('csp-script-hashes.txt', dir)

function fail(msg) {
  console.error(`csp-hashes: ${msg}`)
  process.exit(1)
}

let html
try {
  html = readFileSync(shell, 'utf8')
} catch (e) {
  fail(`cannot read ${fileURLToPath(shell)}: ${e.message}`)
}

const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
// The CSP has style-src 'self' and no style hashes: inline styles would be blocked silently.
const outsideScripts = html.replace(scriptRe, '')
if (/<style\b/i.test(outsideScripts) || /<[a-z][^>]*\sstyle\s*=/i.test(outsideScripts)) {
  fail(`${fileURLToPath(shell)} contains an inline <style> or style= attribute; CSP style-src 'self' would block it`)
}

const tokens = []
for (const [, attrs, body] of html.matchAll(scriptRe)) {
  if (/(?:^|\s)src\s*=/i.test(attrs)) continue // external, covered by 'self'
  tokens.push(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`)
}
writeFileSync(out, tokens.map((t) => t + '\n').join(''))
console.log(`csp-hashes: ${tokens.length} inline script hash(es) -> ${fileURLToPath(out)}`)
