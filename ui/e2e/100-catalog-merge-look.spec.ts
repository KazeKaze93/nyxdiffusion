import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, open } from './helpers'
import { outOfReach, unclear } from './look'

// The new pages of the Catalog, Merge and the presets in the smallest window and in both themes: no word
// too pale or cut without a tip, no button out of its part. Nothing here reaches Civitai or Hugging Face.
const small = { width: 1000, height: 700 }
const inTheme = (page: Page, theme: string) => page.addInitScript((theme) => localStorage.setItem('nyxdiffusion.theme', theme), theme)
const clear = async (page: Page, what: string) => {
  // The entrance of a window or a list is over.
  await page.waitForTimeout(400)
  expect(await unclear(page), `${what}: words`).toEqual([])
  expect(await outOfReach(page), `${what}: in reach`).toEqual([])
}

for (const theme of ['dark', 'light']) {
  test(`[STYLE-027] Updates in the smallest window, ${theme}: the tiles, the window of versions`, async ({ page }) => {
    const release = (id: number, name: string, baseModel: string, published: string) => ({ id, name, baseModel, published, size: 2e8, file: `${name}.safetensors`, picture: '', level: 1, early: false })
    const row = (n: number, name: string, base: string) => ({
      file: `${name}.safetensors`, model: n, version: n * 10, name: 'v1', latest: n * 10 + 1, update: true, baseModel: 'Illustrious',
      about: { name, type: 'LORA', versions: [release(n * 10 + 1, 'v2', base, '2026-11-02T00:00:00Z'), release(n * 10, 'v1', 'Illustrious', '2026-01-02T00:00:00Z')] },
    })
    await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => route.fulfill({ json: { items: [], next: null } }))
    await page.route('**/nyxdiffusion/civitai/enums', (route: Route) => route.fulfill({ json: { types: ['LORA'], bases: ['Illustrious'] } }))
    await page.route('**/nyxdiffusion/civitai/installed', (route: Route) => {
      const { kind } = route.request().postDataJSON() as { kind: string }
      return route.fulfill({ json: { kind, models: kind === 'loras' ? [row(1, 'Old Look', 'Illustrious'), row(2, 'A watercolour with a very long name indeed, and more', 'Flux.1 D'), row(3, 'Third', 'Pony')] : [] } })
    })
    await inTheme(page, theme)
    await open(page)
    await goTo(page, 'Catalog')
    await page.getByRole('tab', { name: /^Updates/ }).click()
    await page.setViewportSize(small)
    await clear(page, 'not checked yet')
    await page.getByRole('button', { name: 'Check for newer versions' }).click()
    await expect(page.getByRole('list', { name: 'Your models with a newer version' }).getByRole('listitem')).toHaveCount(3)
    await clear(page, 'the tiles')
    await page.getByRole('button', { name: 'Choose' }).nth(1).click()
    await page.waitForTimeout(400)
    expect(await unclear(page)).toEqual([])
  })

  test(`[STYLE-027] Merge in the smallest window, ${theme}: every part of it open`, async ({ page }) => {
    await page.route('**/nyxdiffusion/options', async (route: Route) => {
      const answer = await (await route.fetch()).json()
      return route.fulfill({ json: { ...answer, loras: ['style', 'eyes'], merge: { can: true, ranks: [4, 256], rank: 32, loraWeights: [-2, 2], mostLoras: 8, folder: 'NyxDiffusion' } } })
    })
    await page.route('**/nyxdiffusion/merge/blocks?*', (route: Route) => route.fulfill({ json: { blocks: ['BASE', 'IN00', 'M00', 'OUT00'] } }))
    await page.route('**/nyxdiffusion/merge/about', (route: Route) => {
      const { models } = route.request().postDataJSON() as { models: string[] }
      return route.fulfill({ json: { files: Object.fromEntries(models.map((model) => [model, { size: 6.5 * 1024 ** 3, precision: 'f16', loraSizes: { 32: 2e8 } }])), folder: 'D:/models', folders: ['NyxDiffusion', ''], free: 1e11, taken: true } })
    })
    await inTheme(page, theme)
    await open(page)
    await goTo(page, 'Merge')
    await page.setViewportSize(small)
    await clear(page, 'nothing chosen')
    for (const label of ['A', 'B']) {
      await page.getByRole('button', { name: new RegExp(`^${label}: `) }).click()
      await page.getByRole('list', { name: label, exact: true }).getByRole('button').first().click()
    }
    for (const part of ['By blocks', 'Text encoder', 'LoRAs baked in', 'Method']) await page.getByRole('button', { name: new RegExp(`^${part}`) }).click()
    await page.getByRole('radio', { name: 'Add difference' }).click()
    await page.getByRole('switch', { name: 'By blocks' }).click()
    await clear(page, 'mixing')
    for (const tab of ['Bake a LoRA into a checkpoint', 'Extract a LoRA']) {
      await page.getByRole('tab', { name: tab }).click()
      await clear(page, tab)
    }
  })
}
