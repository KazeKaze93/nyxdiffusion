import path from 'node:path'
import react from '@vitejs/plugin-react'
import autoprefixer from 'autoprefixer'
import tailwindcss from 'tailwindcss'
import { defineConfig } from 'vite'

import look from './tailwind.config.js'

const here = import.meta.dirname

/** The sample of the shared parts (sample/main.tsx): one HTML file, never part of the app.
 * `npx vite build -c vite.sample.config.ts`, then node_modules/.sample/index.html. */
export default defineConfig({
  root: path.resolve(here, 'sample'),
  base: './',
  plugins: [
    react(),
    {
      name: 'one-file',
      enforce: 'post',
      generateBundle(_, bundle) {
        const page = Object.values(bundle).find((one) => one.fileName.endsWith('.html'))
        if (!page || page.type !== 'asset') return
        let html = String(page.source).replace(/<script[^>]*src=[^>]*><\/script>|<link rel="stylesheet"[^>]*>/g, '')
        for (const one of Object.values(bundle)) {
          if (one.type === 'chunk') html = html.replace('</body>', () => `<script type="module">${one.code.replaceAll('</script', '<\\/script')}</script></body>`)
          else if (one.fileName.endsWith('.css')) html = html.replace('</head>', () => `<style>${String(one.source)}</style></head>`)
          else continue
          delete bundle[one.fileName]
        }
        page.source = html
      },
    },
  ],
  // Russian words from the app's own translation, without its server.
  resolve: { alias: [{ find: '@/lib/i18n', replacement: path.resolve(here, 'sample/words.ts') }, { find: '@', replacement: path.resolve(here, 'src') }] },
  css: { postcss: { plugins: [tailwindcss({ ...look, content: [`${here}/src/components/ui/*.tsx`, `${here}/sample/*.{html,tsx}`].map((one) => one.replaceAll('\\', '/')) }), autoprefixer()] } },
  build: { outDir: path.resolve(here, 'node_modules/.sample'), emptyOutDir: true },
})
