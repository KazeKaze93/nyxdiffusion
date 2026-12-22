import { defineConfig } from '@playwright/test'

// End-to-end tests of the built page (ui/dist) against the fake host: `npm run e2e`.
// The files run one after another in the order of their names, on one library that starts
// empty: 01 begins from nothing, the last one fills the library past what is kept.
const port = process.env.NYXD_E2E_PORT ?? '7871'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // Longer than the longest wait inside a test (a film being encoded, 120 s): beside the other
  // tests the encoder gets few cores, and a test must not end before its own wait does.
  timeout: 180_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // The browser already on the machine (Edge on Windows); CI may set NYXD_E2E_CHANNEL to
    // chromium after `npx playwright install chromium`.
    channel: process.env.NYXD_E2E_CHANNEL ?? 'msedge',
    viewport: { width: 1600, height: 1000 },
    colorScheme: 'dark',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node e2e/serve.mjs',
    url: `http://127.0.0.1:${port}/nyxdiffusion/options`,
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
})
