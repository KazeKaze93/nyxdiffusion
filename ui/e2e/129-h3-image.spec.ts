import { expect, test, type Page } from '@playwright/test'

import { goTo, makeSheet, open, results, settled, sheets } from './helpers'
import { unclear } from './look'

/* MiniMax H3 Image: one picture at a time is said, the LoRAs of the video model on the same layers are
 * offered as ones that may work, and its set says what it needs. The fake engine has no such model:
 * its family, two LoRAs and the set are given here. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const GB = 1024 ** 3
const file = (name: string, size: number, here = false) => ({ name, folder: 'models', size, here, path: '', page: 'https://huggingface.co/a/b' })

async function play(page: Page) {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    // Whichever checkpoint an earlier test left chosen is of this family.
    options.modelDefaults = Object.fromEntries(options.models.map((name: string) => [name, { ...options.modelDefaults?.[name], family: 'h3image' }]))
    options.batch = { ...options.batch, can: true, alone: ['h3image'] }
    options.settings = { ...options.settings, batch: 2, refs: [], controls: [], regions: null }
    await route.fulfill({ response: answer, json: options })
  })
  await page.route(/\/nyxdiffusion\/models(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const text = JSON.stringify(await answer.json(), (_key, one) => {
      if (!one || typeof one !== 'object') return one
      if (/knight_girl/.test(String(one.file))) return { ...one, base: 'MiniMax H3 Image', line: '' }
      return /pony_look/.test(String(one.file)) ? { ...one, base: 'Video', line: 'MiniMax H3' } : one
    })
    await route.fulfill({ response: answer, body: text })
  })
}

test('[GEN-131] a batch says that this model makes one picture at a time', async ({ page }) => {
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.locator('aside:not([aria-label="The chosen model"])').first().getByRole('button', { name: /^Generation settings: / }).click()
  await expect(page.getByText('This model makes one picture at a time.').first()).toBeVisible()
})

test('[MODEL-157] a LoRA of the video model MiniMax H3 stands under what may work, not under what does not fit', async ({ page }) => {
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^LoRAs/ }).click()
  const tile = (name: string) => page.locator('main').getByRole('button', { name, exact: true })
  await expect(tile('knight_girl')).toBeVisible()
  await expect(tile('pony_look')).toHaveCount(0)
  await page.getByRole('button', { name: /^Another model family, .*\(1\)/ }).click()
  await expect(tile('pony_look')).toBeVisible()
})

test('[GEN-132] a new batch from the picked follows them from an earlier step on: from 20% on this model draws somebody else', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse keeper', 1)
  const [sheet] = await sheets(request)
  await request.post('/nyxdiffusion/mark', { data: { id: sheet.pictures[0].id, picked: true } })
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await results(page)
  const asked = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/nyxdiffusion/sheet'))
  await page.locator(`[data-sheet="${sheet.id}"]`).getByRole('button', { name: /^Batch: / }).click()
  await page.getByRole('menuitem', { name: /^New batch from the picked/ }).click()
  const { refs } = ((await asked).postDataJSON() as { request: { refs: { start: number; turn: boolean }[] } }).request
  expect(refs.map((one) => [one.start, one.turn])).toEqual([[0.1, true]])
  await settled(request)
})

for (const colorScheme of ['dark', 'light'] as const)
  test(`[MODEL-158] its set says the memory and where the licence does not hold (${colorScheme})`, async ({ page }, info) => {
    await page.addInitScript((theme) => localStorage.setItem('nyxdiffusion.theme', theme), colorScheme)
    const files = [file('qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', 15 * GB, true), file('minimax_h3_image_vae_fp16.safetensors', GB), file('minimax_h3_image_pruned_w4a8.safetensors', 12 * GB)]
    await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: [
      { id: 'h3-image', name: 'MiniMax H3 Image', license: 'MiniMax-H3-Image Community License', size: 28 * GB, missing: 13 * GB, ready: false, memory: 16, ram: 32, files },
    ] } }))
    await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs: [] } }))
    await page.setViewportSize({ width: 1000, height: 700 })
    await open(page)
    await goTo(page, 'Settings')
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
    const card = page.locator('[data-kit="h3-image"]')
    for (const words of ['MiniMax H3 Image: large pictures', 'South Korea and the USA', '13.0 GB', '16 GB', '32 GB']) await expect(card).toContainText(words)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await card.scrollIntoViewIfNeeded()
    expect(await unclear(page)).toEqual([])
    await page.screenshot({ path: info.outputPath(`${colorScheme}.png`) })
  })
