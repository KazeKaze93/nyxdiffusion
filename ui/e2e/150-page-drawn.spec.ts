import { expect, test } from '@playwright/test'

import { open } from './helpers'

// The page says of itself whether it stands drawn: the check of a finished build has nothing else
// to go by in the program's own window (app/scripts/smoke.mjs, drawn.mjs).

test('[REL-006] the page says when it is drawn, and takes it back when it goes blank', async ({ page }) => {
  await page.addInitScript(() => {
    const told: boolean[] = []
    Object.assign(globalThis, { __told: told, __TAURI__: { core: { invoke: async (command: string, args: { drawn: boolean }) => void (command === 'page_state' && told.push(args.drawn)) } } })
  })
  const told = () => page.evaluate(() => (globalThis as unknown as { __told: boolean[] }).__told)
  const html = page.locator('html')
  let answer = () => {}
  const held = new Promise<void>((done) => (answer = done))
  await page.route('**/nyxdiffusion/options', async (route) => {
    await held
    await route.fallback()
  })
  await page.goto('/')
  await expect.poll(async () => (await told()).length).toBeGreaterThan(0)
  await page.waitForTimeout(600)
  await expect(html).not.toHaveAttribute('data-drawn')
  expect(await told()).not.toContain(true)
  answer()
  await expect(html).toHaveAttribute('data-drawn', 'yes')
  await expect.poll(async () => (await told()).at(-1)).toBe(true)
  // As a fault in a station does it: React takes the whole page away.
  await page.evaluate(() => document.getElementById('root')!.replaceChildren())
  await expect(html).not.toHaveAttribute('data-drawn')
  await expect.poll(async () => (await told()).at(-1)).toBe(false)
})

test('[REL-006] a page in a browser says it too', async ({ page }) => {
  await open(page)
  await expect(page.locator('html')).toHaveAttribute('data-drawn', 'yes')
})

test('[SAFE-061] the program is told again what one message did not bring', async ({ page }) => {
  await page.addInitScript(() => {
    const told: boolean[] = []
    let fail = true
    Object.assign(globalThis, {
      __told: told,
      __TAURI__: {
        core: {
          invoke: async (command: string, args: { drawn: boolean }) => {
            if (command !== 'page_state') return
            if (args.drawn && fail) {
              fail = false
              throw new Error('not now')
            }
            told.push(args.drawn)
          },
        },
      },
    })
  })
  await open(page)
  // Nothing of it changes again: it is sent once more all the same.
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __told: boolean[] }).__told.at(-1))).toBe(true)
})
