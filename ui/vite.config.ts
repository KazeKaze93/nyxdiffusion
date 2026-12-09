import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Fixed file names: the host rewrites the addresses in index.html and adds its own cache
// buster, so hashed names would only leave stale files behind in the repository.
export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    rollupOptions: {
      output: {
        entryFileNames: 'assets/index.js',
        chunkFileNames: 'assets/index.js',
        assetFileNames: (asset) => (asset.names?.[0]?.endsWith('.css') ? 'assets/index.css' : 'assets/[name][extname]'),
      },
    },
  },
  server: {
    port: 5178,
    proxy: { '/nyxdiffusion': 'http://127.0.0.1:7860', '/file=': 'http://127.0.0.1:7860' },
  },
})
