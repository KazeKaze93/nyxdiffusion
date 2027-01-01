import { expect, test, type APIRequestContext, type Browser } from '@playwright/test'

import { current, open } from './helpers'

// The app's own window keeps the page's settings beside the library too: a browser base that was
// lost, or one from an older start, takes them from there.
const URL = '/nyxdiffusion/page-settings'
const KEYS = { 'nyxdiffusion.splash': 'ring', 'nyxdiffusion.restoreSession': '1', 'nyxdiffusion.clearedResults': '["old"]' }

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

test('[STORAGE-007] sounds switched on in Settings stay on when the page opens anew and when the browser base was lost', async ({ browser, request }) => {
  const sounds = async (page: Awaited<ReturnType<typeof appWindow>>) => {
    // Pressed when it is open already, Settings leads back to the results.
    await expect(current(page)).toBeVisible()
    if ((await current(page).textContent()) !== 'Settings') await page.getByRole('button', { name: 'Settings', exact: true }).click()
    if (!(await page.getByRole('switch', { name: 'Play sounds' }).isVisible())) {
      await page.getByRole('button', { name: 'Sounds', exact: true }).click()
    }
  }
  const check = async (page: Awaited<ReturnType<typeof appWindow>>) => {
    await sounds(page)
    await expect(page.getByRole('switch', { name: 'Play sounds' })).toBeChecked()
    await expect(page.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-valuenow', '55')
    await expect(page.getByRole('switch', { name: 'Sound: A picture picked' })).not.toBeChecked()
  }
  const first = await appWindow(browser)
  await sounds(first)
  await first.getByRole('switch', { name: 'Play sounds' }).click()
  await first.getByRole('switch', { name: 'Sound: A picture picked' }).click()
  await first.getByRole('slider', { name: 'Volume' }).focus()
  await first.keyboard.press('ArrowRight')
  await expect.poll(async () => JSON.parse((await (await request.get(URL)).json()).values['nyxdiffusion.sounds'] ?? '{}')).toEqual({ on: true, volume: 0.55, off: ['pick'], away: false })
  await first.reload()
  await check(first)
  await first.context().close()
  const lost = await appWindow(browser)
  await check(lost)
  await lost.context().close()
})

test('[SAFE-060] a setting put back while its change is on the way stays as it was put back', async ({ browser, request }) => {
  const page = await appWindow(browser)
  await page.evaluate(() => localStorage.setItem('nyxdiffusion.splash', 'ring'))
  await expect.poll(async () => (await (await request.get(URL)).json()).values['nyxdiffusion.splash']).toBe('ring')
  // The library has the change, and its answer is long on the way.
  let arrived = () => {}
  const there = new Promise<void>((done) => (arrived = done))
  let held = true
  await page.route(`**${URL}`, async (route) => {
    if (route.request().method() !== 'POST' || !held) return route.fallback()
    held = false
    await route.fetch()
    arrived()
  })
  await page.evaluate(() => localStorage.setItem('nyxdiffusion.splash', 'path'))
  await there
  await page.evaluate(() => {
    localStorage.setItem('nyxdiffusion.splash', 'ring')
    window.dispatchEvent(new Event('pagehide'))
  })
  await expect.poll(async () => (await (await request.get(URL)).json()).values['nyxdiffusion.splash']).toBe('ring')
  await page.context().close()

  // The same where the answer never came at all.
  const second = await appWindow(browser)
  let lost = true
  await second.route(`**${URL}`, async (route) => {
    if (route.request().method() !== 'POST' || !lost) return route.fallback()
    lost = false
    await route.fetch()
    await route.abort()
  })
  const failed = second.waitForEvent('requestfailed')
  await second.evaluate(() => localStorage.setItem('nyxdiffusion.splash', 'path'))
  await failed
  await second.evaluate(() => localStorage.setItem('nyxdiffusion.splash', 'ring'))
  await expect.poll(async () => (await (await request.get(URL)).json()).values['nyxdiffusion.splash']).toBe('ring')
  await second.context().close()
})
