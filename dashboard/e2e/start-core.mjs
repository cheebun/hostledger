// Playwright webServer command: builds the debug hostledger-core and serves the BUILT dashboard
// (dashboard/dist/client) on a fresh temp SQLite file. Run `pnpm --dir dashboard build` first.
// Usage: node e2e/start-core.mjs <port>
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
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
  },
})
core.on('exit', (code, signal) => {
  cleanup()
  process.exit(code ?? (signal ? 1 : 0))
})
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => core.kill(sig))
