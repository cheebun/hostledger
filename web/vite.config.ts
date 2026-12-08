import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'

export default defineConfig({
  server: {
    port: 3000,
    // Backend routes go to the Rust server started separately (`make run`).
    proxy: Object.fromEntries(
      ['/api', '/healthz'].map((p) => [p, 'http://127.0.0.1:8080']),
    ),
  },
  plugins: [
    tanstackStart({ spa: { enabled: true } }),
    // react's vite plugin must come after start's vite plugin
    viteReact(),
  ],
})
