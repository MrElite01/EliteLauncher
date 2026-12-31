import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const source = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))

export default defineConfig({
  root: source('./src/renderer'),
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@renderer': source('./src/renderer/src'),
      '@shared': source('./src/shared'),
      '@main': source('./src/main'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: source('./out/renderer'),
    emptyOutDir: true,
    target: 'es2022',
  },
})
