// Playwright webServer command: builds the debug hostledger-core and serves the BUILT dashboard
// (dashboard/dist/client) on a fresh temp SQLite file. Run `pnpm --dir dashboard build` first.
// Also starts a loopback mock of the whois source on <port> + 1 and points the core at it, so no test reaches
// ipwho.is. Usage: node e2e/start-core.mjs <port>
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './admin.ts'

const port = process.argv[2]
if (!/^\d+$/.test(port ?? '')) {
  console.error('start-core: usage: node e2e/start-core.mjs <port>')
  process.exit(2)
}

const repo = fileURLToPath(new URL('../../', import.meta.url))
const dashboardDir = join(repo, 'dashboard/dist/client')
if (!existsSync(join(dashboardDir, '_shell.html'))) {
  console.error(`start-core: ${dashboardDir}/_shell.html missing; run \`pnpm --dir dashboard build\` first`)
  process.exit(1)
}

const build = spawnSync('cargo', ['build', '-p', 'hostledger-core'], { cwd: repo, stdio: 'inherit' })
if (build.status !== 0) process.exit(build.status ?? 1)

// The mock whois source. `GET /<address>?fields=…` answers like ipwho.is: `46.*` succeeds once and then fails, any
// other address succeeds with the organisation numbered by how often it was asked. `GET /__count/<address>` tells the
// tests how many lookups reached it for that address.
const whoisPort = Number(port) + 1
const asked = new Map()
const mock = createServer(function answer(req, res) {
  const url = new URL(req.url ?? '/', 'http://mock')
  function send(status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const counted = url.pathname.match(/^\/__count\/(.+)$/)
  if (counted) return send(200, { count: asked.get(decodeURIComponent(counted[1])) ?? 0 })
  const address = decodeURIComponent(url.pathname.slice(1))
  // The core always narrows the answer; anything else is not a lookup it would send.
  if (req.method !== 'GET' || !address || !url.searchParams.get('fields')) return send(400, { success: false })
  const n = (asked.get(address) ?? 0) + 1
  asked.set(address, n)
  if (address.startsWith('46.') && n > 1) return send(200, { success: false, message: 'Mock failure' })
  send(200, {
    success: true,
    country: 'Japan',
    country_code: 'JP',
    region: 'Kanto',
    city: 'Tokyo',
    connection: { asn: 2516, org: `Mock Net ${n}`, isp: 'Mock ISP' },
  })
})
await new Promise((resolve, reject) => {
  mock.once('error', reject)
  mock.listen(whoisPort, '127.0.0.1', resolve)
})

const bin = join(process.env.CARGO_TARGET_DIR ?? join(repo, 'target'), 'debug/hostledger-core')
const dataDir = mkdtempSync(join(tmpdir(), 'hostledger-e2e-'))
const cleanup = () => rmSync(dataDir, { recursive: true, force: true })

// cwd is the temp dir so a developer's .env in the repo is never loaded.
const core = spawn(bin, [], {
  cwd: dataDir,
  stdio: 'inherit',
  env: {
    PATH: process.env.PATH,
    RUST_LOG: process.env.RUST_LOG ?? 'warn',
    HOSTLEDGER_ADDR: `127.0.0.1:${port}`,
    HOSTLEDGER_DASHBOARD_DIR: dashboardDir,
    DATABASE_URL: `sqlite://${join(dataDir, 'e2e.db')}`,
    HOSTLEDGER_ADMIN_EMAIL: ADMIN_EMAIL,
    HOSTLEDGER_ADMIN_PASSWORD: ADMIN_PASSWORD,
    // Empty: never fetch exchange rates, so e2e runs stay off the network.
    HOSTLEDGER_RATES_URL: '',
    // The loopback mock above: lookups never leave the machine.
    HOSTLEDGER_WHOIS_URL: `http://127.0.0.1:${whoisPort}`,
  },
})
core.on('exit', (code, signal) => {
  mock.close()
  cleanup()
  process.exit(code ?? (signal ? 1 : 0))
})
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => core.kill(sig))
