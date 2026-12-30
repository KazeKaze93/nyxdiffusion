import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { choose, goTo, makeSheet, notice, open, results, settled, sheets } from './helpers'

// Fields of Generate that are pinned: nothing but the user's own hand changes them.

// The server keeps the settings of the last batch: they are given back to the tests that come after.
let before: Record<string, unknown> = {}
test.beforeAll(async ({ request }) => {
  await settled(request)
  before = (await (await request.get('/nyxdiffusion/options')).json()).settings
})
test.afterAll(async ({ request }) => {
  await request.post('/nyxdiffusion/sheet', { data: { request: { ...before, prompt: before.prompt || 'a lighthouse', count: 1, cards: [], refs: [], controls: [], regions: null } } })
  await settled(request)
})

const form = (page: Page) => page.getByRole('region', { name: 'Generation settings' })
const line = (page: Page) => page.getByRole('button', { name: /^Generation settings: / })
const pin = (page: Page, name: string) => form(page).getByRole('button', { name: `Pin: ${name}`, exact: true })
const field = (page: Page, name: string) => form(page).getByLabel(name, { exact: true })
/** The form as it is kept between two starts. */
const session = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('nyxdiffusion.session') ?? '{}') as Record<string, unknown>)

async function begin(page: Page, request: APIRequestContext, form: Record<string, unknown> = {}) {
  await settled(request)
  const { settings, defaults } = await (await request.get('/nyxdiffusion/options')).json()
  await page.addInitScript((kept) => {
    if (sessionStorage.getItem('pins')) return
    sessionStorage.setItem('pins', '1')
    localStorage.setItem('nyxdiffusion.session', JSON.stringify(kept))
  }, { ...settings, ...defaults, model: 'fake-a.safetensors', prompt: '', cards: [], refs: [], controls: [], seed: -1, ...form })
  await open(page)
  await goTo(page, 'Generate')
}
async function recipe(request: APIRequestContext, name: string, more: Record<string, unknown>) {
  const { settings, defaults } = await (await request.get('/nyxdiffusion/options')).json()
  const { recipes } = await (await request.get('/nyxdiffusion/recipes')).json()
  for (const { id } of recipes) await request.post('/nyxdiffusion/recipes/delete', { data: { id } })
  const saved = await request.post('/nyxdiffusion/recipes/save', { data: { name, note: '', request: { ...settings, ...defaults, cards: [], refs: [], ...more }, finish: null, axes: null } })
  expect(saved.ok()).toBe(true)
}
async function put(page: Page, name: string, value: string) {
  await field(page, name).fill(value)
  await field(page, name).press('Enter')
}

test('[GEN-140] a recipe leaves the pinned size, seed and model alone, says so, and Undo gives the rest back', async ({ page, request }) => {
  await recipe(request, 'Harbour', { prompt: 'a harbour', width: 512, height: 768, steps: 33, cfg: 7, seed: 41, model: 'fake-b.safetensors', clipSkip: 2 })
  await begin(page, request, { prompt: 'my own words', width: 1024, height: 640, seed: 77, steps: 21 })
  await line(page).click()
  for (const name of ['Model', 'Size', 'Seed']) {
    await pin(page, name).click()
    await expect(pin(page, name)).toHaveAttribute('aria-pressed', 'true')
  }
  await page.keyboard.press('Escape')
  await expect(line(page)).toHaveAccessibleName(/Pinned: Model, Size, Seed/)
  await goTo(page, 'Recipes')
  await page.locator('article').getByRole('button', { name: 'Use', exact: true }).click()
  await expect(notice(page)).toContainText('Pinned, so left as they were: Model, Size, Seed.')
  await expect(page.getByLabel('Prompt', { exact: true })).toHaveValue('a harbour')
  await expect.poll(() => session(page)).toMatchObject({ prompt: 'a harbour', width: 1024, height: 640, seed: 77, steps: 33, model: 'fake-a.safetensors', pins: ['model', 'size', 'seed'] })
  // What goes with the recipe's model stays away with it.
  expect((await session(page)).clipSkip || 0).toBe(0)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => session(page)).toMatchObject({ prompt: 'my own words', width: 1024, height: 640, seed: 77, steps: 21 })
  // Kept with the form over a new start, and the hand may change what is pinned.
  await page.reload()
  await expect(line(page)).toHaveAccessibleName(/Pinned: Model, Size, Seed/)
  await line(page).click()
  await put(page, 'Width', '896')
  await expect.poll(() => session(page)).toMatchObject({ width: 896, pins: ['model', 'size', 'seed'] })
  // Unpinned, the recipe gives everything again.
  for (const name of ['Model', 'Size', 'Seed']) await pin(page, name).click()
  await expect(pin(page, 'Size')).toHaveAttribute('aria-pressed', 'false')
  await goTo(page, 'Recipes')
  await page.locator('article').getByRole('button', { name: 'Use', exact: true }).click()
  await expect(notice(page)).not.toContainText('Pinned')
  await expect.poll(() => session(page)).toMatchObject({ width: 512, height: 768, seed: 41, model: 'fake-b.safetensors', clipSkip: 2 })
})

test('[GEN-141] the settings of a batch and of a file leave the pinned fields alone; one line of the file taken by itself does not', async ({ page, request }) => {
  await begin(page, request, { width: 512, height: 512, steps: 12, seed: 5 })
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a lighthouse', width: 640, height: 832, steps: 27, cfg: 6, seed: 900, count: 1, cards: [], refs: [], controls: [] } } })
  await settled(request)
  await page.reload()
  await line(page).click()
  await pin(page, 'Steps').click()
  await pin(page, 'Size').click()
  const [batch] = await sheets(request)
  const png = await (await request.get(`/nyxdiffusion/image/${batch.pictures[0].id}/full`)).body()
  // The file: all of it, then its size alone.
  const drop = () =>
    page.evaluate((bytes) => {
      const data = new DataTransfer()
      data.items.add(new File([Uint8Array.from(atob(bytes), (one) => one.charCodeAt(0))], 'lighthouse.png', { type: 'image/png' }))
      for (const kind of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(kind, { dataTransfer: data, bubbles: true, cancelable: true }))
    }, png.toString('base64'))
  await drop()
  const window = page.getByRole('dialog').filter({ hasText: 'lighthouse.png' })
  // It says beforehand what it takes and what stays.
  await expect(window).toContainText(/words, .*seed.* · Pinned: Size, Steps/)
  await window.getByRole('button', { name: 'Use its settings' }).click()
  await expect(notice(page)).toContainText('Pinned, so left as they were: Size, Steps.')
  await expect(notice(page)).toContainText('Took its settings from lighthouse.png:')
  await expect(notice(page)).not.toContainText(/: [^.]*\b(size|steps)\b[^.]*\. Pinned/)
  await expect.poll(() => session(page)).toMatchObject({ prompt: 'a lighthouse', width: 512, height: 512, steps: 12, seed: 900 })
  // By itself a line is asked for by name.
  await drop()
  await window.getByText('640 × 832').locator('xpath=ancestor::div[contains(@class, "grid")][1]').getByRole('button', { name: 'Take', exact: true }).click()
  await expect.poll(() => session(page)).toMatchObject({ width: 640, height: 832, steps: 12, pins: ['steps', 'size'] })
  await page.keyboard.press('Escape')
  // The batch, from its menu.
  await results(page)
  await page.locator(`[data-sheet="${batch.id}"]`).getByRole('button', { name: /^Batch: / }).click()
  await page.getByRole('menuitem', { name: 'Use its prompt and settings' }).click()
  await expect(notice(page)).toHaveText(/Prompt and settings taken\. Pinned, so left as they were: Steps\./)
  await expect.poll(() => session(page)).toMatchObject({ steps: 12, cfg: 6, seed: 900 })
})

test('[GEN-142] another model picked by hand brings its settings, not over the pinned ones; the pin holds the model picked', async ({ page, request }) => {
  const other = 'fake-b.safetensors'
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), checkpointDefaults: { [other]: { steps: 30, cfg: 4, width: 832, height: 1216 } } } })
  })
  await begin(page, request, { steps: 21, cfg: 9, width: 1024, height: 640 })
  await line(page).click()
  for (const name of ['Model', 'Steps', 'Size']) await pin(page, name).click()
  await choose(page, form(page).getByRole('combobox', { name: 'Model', exact: true }), other)
  await expect(notice(page)).toContainText('taken: CFG 4. Pinned, so left as they were: Size, Steps.')
  await expect.poll(() => session(page)).toMatchObject({ model: other, steps: 21, width: 1024, height: 640, cfg: 4 })
})

test('[GEN-143] pins are forgotten with the session, and the pin of a model that is gone does not hold another one', async ({ page, request }) => {
  await begin(page, request, { model: 'gone.safetensors', pins: ['model', 'cfg', 'nonsense'] })
  await expect(line(page)).toHaveAccessibleName(/Pinned: CFG\. /)
  await line(page).click()
  await expect(pin(page, 'Model')).toHaveAttribute('aria-pressed', 'false')
  // Loaded now, unnamed: the pin holds this one by its name.
  await pin(page, 'Model').click()
  await expect.poll(() => session(page)).toMatchObject({ pins: ['cfg', 'model'], model: expect.stringMatching(/./) })
  await page.evaluate(() => localStorage.setItem('nyxdiffusion.restoreSession', '0'))
  await page.reload()
  await expect(line(page)).toBeVisible()
  await expect(line(page)).not.toHaveAccessibleName(/Pinned/)
  await page.evaluate(() => localStorage.setItem('nyxdiffusion.restoreSession', '1'))
})

test('[GEN-144] a pin is reached by the keyboard, moves nothing and is seen only where it is pinned', async ({ page, request }) => {
  await makeSheet(request, 'a pier', 1)
  await begin(page, request)
  await page.setViewportSize({ width: 960, height: 520 })
  await line(page).click()
  /** From the field above: the form itself may scroll. */
  const box = async () => {
    const [steps, width] = [await field(page, 'Steps').boundingBox(), await field(page, 'Width').boundingBox()]
    return [steps!.y - width!.y, steps!.x, steps!.width, steps!.height]
  }
  const before = await box()
  await expect(pin(page, 'Steps')).toHaveCSS('opacity', '0')
  // Tab goes from field to field; the pin is set from inside the field, in a Russian layout too.
  await field(page, 'Steps').focus()
  await page.keyboard.press('Tab')
  await expect(pin(page, 'Steps')).not.toBeFocused()
  await expect(field(page, 'CFG')).toBeFocused()
  await field(page, 'Steps').focus()
  await field(page, 'Steps').dispatchEvent('keydown', { code: 'KeyP', key: 'з', altKey: true, bubbles: true, cancelable: true })
  await expect(pin(page, 'Steps')).toHaveAttribute('aria-pressed', 'true')
  await field(page, 'Width').focus()
  await expect(pin(page, 'Steps')).toHaveCSS('opacity', '1')
  expect(await box()).toEqual(before)
})
