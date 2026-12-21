import { expect, test, type Page } from '@playwright/test'

import { open } from './helpers'

// The app's own page (app/splash): setup, the engine starting, a failure. It is opened from disk
// with a fake `window.__TAURI__` that answers as the shell (app/src-tauri/src/main.rs) does and
// keeps the commands it was given. And the engine's page telling the shell its look (set_look).

const SPLASH = new URL('../../app/splash/index.html', import.meta.url).href

/** A computed style of an element (the e2e build has no DOM types). */
const styleOf = (locator: import('@playwright/test').Locator, name: string) =>
  locator.evaluate((element, name) => (globalThis as unknown as { getComputedStyle: (of: unknown) => Record<string, string> }).getComputedStyle(element)[name], name)

type Fake = { look?: [string, string]; failed?: string; configured?: boolean }

async function withShell(page: Page, fake: Fake) {
  await page.addInitScript((fake: Fake) => {
    const calls: [string, unknown][] = []
    const lines = ['Loading the core', 'RuntimeError: CUDA out of memory.']
    const global = globalThis as unknown as Record<string, unknown>
    global.__calls = calls
    global.__TAURI__ = {
      event: { listen: async () => () => undefined },
      core: {
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          calls.push([command, args])
          if (command === 'look') {
            if (!fake.look) throw new Error('an older shell')
            return fake.look
          }
          if (command === 'words') return { code: 'en', strings: {} }
          if (command === 'engine_lines') return lines
          if (command === 'engine_status') return fake.failed ? { phase: 'failed', message: fake.failed, lines } : { phase: 'starting', message: '', lines }
          if (command === 'setup_info') {
            return { root: 'D:/Nyx', settings: { models: { root: 'D:/Models' } }, nvidia: true, python_size: '3 GB', cards: 'a card', small: 0, models: ['D:/Models'], comfyui: [], old_data: [], library_has_data: true, configured: !!fake.configured }
          }
          return undefined
        },
      },
    }
  }, fake)
}

const calls = (page: Page, name: string) =>
  page.evaluate((name) => ((globalThis as unknown as { __calls: [string, unknown][] }).__calls).filter(([command]) => command === name), name)

test('the start page takes the look of the engine page: light, and still with less motion', async ({ page }) => {
  await withShell(page, { look: ['light', 'less'], configured: true })
  await page.goto(SPLASH + '#start')
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-theme', 'light')
  await expect(root).toHaveAttribute('data-motion', 'less')
  await expect(page.getByRole('heading', { name: 'Starting the engine' })).toBeVisible()
  // Dark text on the orange: the page's primary-foreground, not white.
  const card = await styleOf(page.locator('#start'), 'backgroundColor')
  expect(card).toBe('rgb(255, 255, 255)')
  // With less motion a step's card only fades in, shorter, and the running segment stands.
  expect(await styleOf(page.locator('#start'), 'animationName')).toBe('fade')
  expect(await styleOf(page.locator('#start'), 'animationDuration')).toBe('0.12s')
  expect(await styleOf(page.locator('#start .line span'), 'animationName')).toBe('none')
})

test('a shell that cannot say the look leaves the start page dark', async ({ page }) => {
  await withShell(page, { configured: false })
  await page.goto(SPLASH + '#setup')
  await expect(page.getByRole('heading', { name: 'Set up' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const start = page.getByRole('button', { name: 'Start', exact: true })
  expect(await styleOf(start, 'color')).not.toBe('rgb(255, 255, 255)')
})

test('a failure is one card: its title, the cause in words, start again, and the details open until hidden', async ({ page }) => {
  const cause = 'The engine ran out of graphics memory while loading. Close other programs that use the graphics card, then start again.'
  await withShell(page, { look: ['dark', 'system'], failed: cause })
  await page.goto(SPLASH + '#failed')
  const card = page.getByRole('alert')
  await expect(card.getByRole('heading', { name: 'The engine stopped' })).toBeVisible()
  await expect(card).toContainText(cause)
  const log = page.locator('#console-box')
  await expect(log).toBeVisible()
  await expect(log).toContainText('CUDA out of memory')
  const details = card.getByRole('button', { name: 'Hide the details' })
  await expect(details).toHaveAttribute('aria-expanded', 'true')
  await details.click()
  await expect(log).toBeHidden()
  await expect(card.getByRole('button', { name: 'Show the details' })).toHaveAttribute('aria-expanded', 'false')
  await card.getByRole('button', { name: 'Show the details' }).click()
  await expect(log).toBeVisible()
  // Start again starts the engine and leaves the failure.
  await card.getByRole('button', { name: 'Start again' }).click()
  await expect.poll(async () => (await calls(page, 'start_engine')).length).toBe(1)
  await expect(page.getByRole('heading', { name: 'Starting the engine' })).toBeVisible()
  await expect(card).toBeHidden()
})

test('the engine page tells the shell its theme and motion, once and on each change', async ({ page }) => {
  await withShell(page, {})
  await open(page)
  await expect.poll(async () => (await calls(page, 'set_look')).at(-1)?.[1]).toEqual({ theme: 'dark', motion: 'system' })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('radio', { name: 'Light' }).click()
  await expect.poll(async () => (await calls(page, 'set_look')).at(-1)?.[1]).toEqual({ theme: 'light', motion: 'system' })
  await page.getByRole('radio', { name: 'None' }).click()
  await expect.poll(async () => (await calls(page, 'set_look')).at(-1)?.[1]).toEqual({ theme: 'light', motion: 'none' })
  const told = (await calls(page, 'set_look')).length
  // The same look again tells nothing.
  await page.getByRole('radio', { name: 'None' }).click()
  await page.waitForTimeout(200)
  expect((await calls(page, 'set_look')).length).toBe(told)
  // Back to dark for the tests after this one, which share the browser's storage.
  await page.getByRole('radio', { name: 'Dark' }).click()
  await page.getByRole('radio', { name: 'Like the system' }).last().click()
})
