import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Build metadata, outside dist/client so it is never served or shipped.
const metaDir = new URL('./dist/meta/', import.meta.url)

/** npm package name of a module id under node_modules, else null. Handles pnpm's
 * `.pnpm/<name>@<ver>/node_modules/<name>/…` layout (last node_modules wins) and scoped names. */
function packageName(id: string): string | null {
  const path = id.replace(/^\0/, '').split('?')[0].replaceAll('\\', '/')
  const at = path.lastIndexOf('/node_modules/')
  if (at < 0) return null
  const [first, second] = path.slice(at + '/node_modules/'.length).split('/')
  if (!first || first.startsWith('.')) return null
  if (first.startsWith('@')) return second ? `${first}/${second}` : null
  return first
}

/** Writes dist/meta/bundled-packages.json: the npm packages in the client bundle, for
 * scripts/web-notices.mjs (notices for shipped code only, not build tooling). */
function bundledPackages(): Plugin {
  return {
    name: 'hostledger:bundled-packages',
    apply: 'build',
    generateBundle() {
      if (this.environment.name !== 'client') return
      const names = new Set<string>()
      for (const id of this.getModuleIds()) {
        const name = packageName(id)
        if (name) names.add(name)
      }
      mkdirSync(metaDir, { recursive: true })
      writeFileSync(
        new URL('bundled-packages.json', metaDir),
        `${JSON.stringify([...names].sort(), null, 2)}\n`,
      )
    },
  }
}

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

export default defineConfig({
  define: { __DASHBOARD_VERSION__: JSON.stringify(version) },
  resolve:{ alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    port: 3000,
    // Backend routes go to the Rust server started separately (`make run`).
    proxy: Object.fromEntries(
      ['/api', '/healthz'].map((p) => [p, 'http://127.0.0.1:8080']),
    ),
  },
  plugins: [
    tailwindcss(),
    tanstackStart({ spa: { enabled: true } }),
    // react's vite plugin must come after start's vite plugin
    viteReact(),
    bundledPackages(),
  ],
})
