import { expect, test, type APIRequestContext, type Browser } from '@playwright/test'

import { open } from './helpers'

// The app's own window keeps the page's settings beside the library too: a browser base that was
// lost, or one from an older start, takes them from there.
const URL = '/nyxdiffusion/page-settings'
const KEYS = { 'nyxdiffusion.splash': 'ring', 'nyxdiffusion.restoreSession': '0', 'nyxdiffusion.clearedResults': '["old"]' }

/** A window of the app with a browser base of its own: empty, or with what is given. */
async function appWindow(browser: Browser, base: Record<string, string> = {}, app = true) {
  const context = await browser.newContext()
  await context.addInitScript(
    ({ base, app }) => {
      if (app) (globalThis as unknown as Record<string, unknown>).__TAURI__ = { core: { invoke: async () => undefined }, event: { listen: async () => () => undefined } }
      if (sessionStorage.getItem('begun')) return
      sessionStorage.setItem('begun', '1')
      for (const [key, value] of Object.entries(base)) localStorage.setItem(key, value)
    },
    { base, app },
  )
  const page = await context.newPage()
  await open(page)
  return page
}
const kept = (page: Awaited<ReturnType<typeof appWindow>>, key: string) => page.evaluate((key) => localStorage.getItem(key), key)

// Before as well: an earlier file's test may have left settings of the app's.
const clean = async ({ request }: { request: APIRequestContext }) => {
  const { rev, values } = await (await request.get(URL)).json()
  await request.post(URL, { data: { rev, changes: Object.fromEntries(Object.keys(values).map((key) => [key, null])) } })
}
test.beforeAll(({ request }) => clean({ request }))
test.afterAll(({ request }) => clean({ request }))

test('[STORAGE-005] settings chosen in the app come back when the browser base was lost', async ({ browser, request }) => {
  const first = await appWindow(browser)
  await first.evaluate((keys) => Object.entries(keys).forEach(([key, value]) => localStorage.setItem(key, value)), KEYS)
  await expect.poll(async () => (await (await request.get(URL)).json()).values).toMatchObject(KEYS)
  await first.context().close()

  // An empty base: all of it is put back before the page reads it.
  const lost = await appWindow(browser)
  await expect(lost.locator('html')).toHaveAttribute('data-splash', 'ring')
  for (const [key, value] of Object.entries(KEYS)) expect(await kept(lost, key)).toBe(value)

  // Changed and closed at once: it is not lost; and taken away stays away.
  await lost.evaluate(() => {
    localStorage.setItem('nyxdiffusion.splash', 'path')
    localStorage.removeItem('nyxdiffusion.clearedResults')
  })
  await lost.reload()
  await lost.context().close()
  const older = await appWindow(browser, { 'nyxdiffusion.rev': '1', 'nyxdiffusion.splash': 'list', 'nyxdiffusion.figure': 'none' })
  await expect(older.locator('html')).toHaveAttribute('data-splash', 'path')
  expect(await kept(older, 'nyxdiffusion.clearedResults')).toBeNull()
  expect(await kept(older, 'nyxdiffusion.figure')).toBeNull()
  await older.context().close()

  // A browser tab has settings of its own.
  const tab = await appWindow(browser, {}, false)
  await expect(tab.locator('html')).toHaveAttribute('data-splash', 'list')
  await tab.evaluate(() => localStorage.setItem('nyxdiffusion.splash', 'ring'))
  await tab.waitForTimeout(600)
  expect((await (await request.get(URL)).json()).values['nyxdiffusion.splash']).toBe('path')
  await tab.context().close()
})
