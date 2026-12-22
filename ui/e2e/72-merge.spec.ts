import { expect, test, type Page, type Route } from '@playwright/test'

import { choose, current, goTo, open } from './helpers'

// The Merge station (critique 2026-12-22, items 1–7): three tabs, the shares as a bar, results on
// one seed beside the form, and what the file will be before it is written. The fake engine cannot
// merge: it is made to say it can, and the recipe is taken off a request once it has been read.

interface Sent {
  prompt: string
  model: string
  seed: number
  count: number
  merge?: { a: string; b: string; ratio: number; loras: { name: string; weight: number }[] }
}

async function merging(page: Page, about: Record<string, unknown> = {}) {
  const sent: Sent[] = []
  const saved: Record<string, unknown>[] = []
  await page.route('**/nyxdiffusion/options', async (route: Route) => {
    const answer = await (await route.fetch()).json()
    return route.fulfill({ json: { ...answer, loras: ['style', 'eyes'], merge: { can: true, ranks: [4, 256], rank: 32, loraWeights: [-2, 2], mostLoras: 8, folder: 'NyxDiffusion' } } })
  })
  await page.route('**/nyxdiffusion/sheet', (route: Route) => {
    const body = route.request().postDataJSON() as { request: Sent }
    sent.push(body.request)
    return route.continue({ postData: JSON.stringify({ ...body, request: { ...body.request, merge: undefined } }) })
  })
  await page.route('**/nyxdiffusion/merge/blocks?*', (route: Route) => route.fulfill({ json: { blocks: ['BASE', 'IN00', 'M00', 'OUT00'] } }))
  await page.route('**/nyxdiffusion/merge/about', (route: Route) => {
    const { models, name } = route.request().postDataJSON() as { models: string[]; name: string }
    const file = { size: 6.5 * 1024 ** 3, precision: 'f16', loraSizes: { 32: 200 * 1024 ** 2, 64: 400 * 1024 ** 2 } }
    return route.fulfill({
      json: { files: Object.fromEntries(models.map((model) => [model, file])), folder: 'D:/models/checkpoints/NyxDiffusion', free: 100 * 1024 ** 3, taken: name === 'taken', ...about },
    })
  })
  await page.route('**/nyxdiffusion/merge/save', (route: Route) => {
    saved.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ status: 400, json: { error: 'Stopped here by the test.' } })
  })
  await open(page)
  // Each comparison is one picture of each, however many Generate makes.
  await goTo(page, 'Generate')
  await page.locator('aside input[type=number]').first().fill('3')
  await goTo(page, 'Merge')
  await page.getByRole('region', { name: 'Comparison on one seed' }).getByLabel('Prompt').fill('a quiet harbour')
  return { sent, saved }
}
const names = async (page: Page) => ((await (await page.request.get('/nyxdiffusion/options')).json()) as { models: string[] }).models
const pickModel = (page: Page, label: string, model: string) => choose(page, page.getByRole('combobox', { name: label, exact: true }), model)

test('a merge: its shares, its results on one seed, the file it will be, and its name', async ({ page }) => {
  const { sent, saved } = await merging(page)
  const [a, b] = await names(page)
  const compare = page.getByRole('button', { name: 'Compare A · merge · B' })
  await expect(compare).toBeDisabled()
  await pickModel(page, 'A', a)
  await pickModel(page, 'B', b)
  const form = page.getByRole('region', { name: 'Checkpoint merge' })
  await form.getByRole('slider', { name: 'Share of B', exact: true }).press('ArrowRight')
  await expect(form).toContainText('49%')
  await expect(form).toContainText('51%')

  await compare.click()
  const row = page.getByRole('group', { name: / · Merge · / })
  await expect(row.getByRole('figure')).toHaveCount(3)
  await expect(row.getByRole('img')).toHaveCount(0)
  await expect(row.locator('img')).toHaveCount(3)
  expect(sent.map((one) => [one.model, one.merge?.ratio, one.count])).toEqual([[a, undefined, 1], [a, 0.51, 1], [b, undefined, 1]])
  expect(sent[0].seed).toBeGreaterThanOrEqual(0)
  // The prompt is Generate's own.
  expect(sent.map((one) => one.prompt)).toEqual(['a quiet harbour', 'a quiet harbour', 'a quiet harbour'])
  expect(new Set(sent.map((one) => one.seed)).size).toBe(1)
  // Still on the station; a picture opens large, with the others of its row beside it.
  await row.getByRole('button', { name: 'Open Merge' }).click()
  await expect(page.getByRole('dialog', { name: 'Picture, large' })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Compare 25 · 50 · 75%' }).click()
  await expect(page.getByRole('group', { name: '25% · 50% · 75%' }).locator('img')).toHaveCount(3)
  expect(sent.slice(3).map((one) => one.merge?.ratio)).toEqual([0.25, 0.5, 0.75])
  // Each block with a share of its own: there is no one share to vary.
  await form.getByRole('switch', { name: 'By blocks' }).click()
  await expect(page.getByRole('button', { name: 'Compare 25 · 50 · 75%' })).toBeDisabled()
  await form.getByRole('switch', { name: 'By blocks' }).click()

  const facts = form.locator('dl')
  await expect(facts).toContainText('fp16')
  await expect(facts).toContainText('about 6.5 GB')
  await expect(facts).toContainText('100.0 GB')
  await expect(facts).toContainText('D:/models/checkpoints/NyxDiffusion')
  await form.getByLabel("The new checkpoint's name").fill('taken')
  await expect(form.getByRole('note')).toContainText('A file with this name is there already')
  await expect(form.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await form.getByLabel("The new checkpoint's name").fill('mine')
  await expect(form.getByRole('note')).toHaveCount(0)
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Stopped here by the test.')
  expect(saved[0]).toMatchObject({ name: 'mine', merge: { a, b } })

  // The difference is written with the names of the checkpoints.
  await form.getByRole('radio', { name: 'Add difference' }).click()
  await expect(form.locator('[data-formula]')).toHaveCount(0)
  await expect(form.getByRole('combobox', { name: 'C: what B was trained from' })).toBeVisible()
})

test('baking: LoRAs with weights, one left out for now, before and after on one seed', async ({ page }) => {
  const { sent } = await merging(page, { free: 1024 })
  const [a, b] = await names(page)
  await pickModel(page, 'A', a)
  await pickModel(page, 'B', b)
  await page.getByRole('tab', { name: 'Bake LoRA' }).click()
  const form = page.getByRole('region', { name: 'Bake LoRA' })
  const compare = page.getByRole('button', { name: 'Compare before and after' })
  await expect(form.getByRole('combobox', { name: 'B', exact: true })).toHaveCount(0)
  await expect(compare).toBeDisabled()
  await choose(page, form.getByRole('combobox', { name: 'Bake in a LoRA' }), 'style')
  await choose(page, form.getByRole('combobox', { name: 'Bake in a LoRA' }), 'eyes')
  await form.getByRole('switch', { name: 'Use eyes' }).click()
  await compare.click()
  await expect(page.getByRole('group', { name: / · With the LoRAs$/ }).locator('img')).toHaveCount(2)
  // The other checkpoint of the merge tab has no part in it.
  expect(sent.map((one) => [one.model, one.merge?.b, one.merge?.loras])).toEqual([[a, undefined, undefined], [a, '', [{ name: 'style', weight: 1 }]]])
  await expect(form.getByRole('note')).toContainText('Not enough room on the disk')
  await form.getByRole('switch', { name: 'Use style' }).click()
  await expect(compare).toBeDisabled()
  // The other tab kept what it had.
  await page.getByRole('tab', { name: 'Checkpoint merge' }).click()
  await expect(page.getByRole('combobox', { name: 'B', exact: true })).toHaveText(b)
})

test('extracting: the size of the file by its rank, and the LoRA beside what it was taken from', async ({ page }) => {
  const { sent } = await merging(page)
  const [a, b] = await names(page)
  await page.route('**/nyxdiffusion/merge/extract', (route: Route) =>
    route.fulfill({
      json: { file: 'NyxDiffusion/style.safetensors', job: { id: 'x1', kind: 'lora_extract', state: 'done', total: 1, done: 1, progress: 1, error: '', pictures: [], sheet: '', notes: { file: 'NyxDiffusion/style.safetensors', kind: 'loras' } } },
    }),
  )
  await page.getByRole('tab', { name: 'Extract LoRA' }).click()
  const form = page.getByRole('region', { name: 'Extract LoRA' })
  const compare = page.getByRole('button', { name: 'Compare the extracted LoRA' })
  await pickModel(page, 'The checkpoint that was trained', a)
  await pickModel(page, 'The checkpoint it was trained from', b)
  await expect(form).toContainText('about 200 MB')
  await form.getByRole('radio', { name: '64' }).click()
  await expect(form).toContainText('about 400 MB')
  await expect(compare).toBeDisabled()
  await form.getByRole('button', { name: 'Extract', exact: true }).click()
  await compare.click()
  await expect(page.getByRole('group', { name: / · \+ style · / }).locator('img')).toHaveCount(3)
  expect(sent.map((one) => [one.model, one.merge?.loras])).toEqual([[b, undefined], [b, [{ name: 'style', weight: 1 }]], [a, undefined]])
})

test('one checkpoint only: said, with the way to the Catalog; baking works', async ({ page }) => {
  await merging(page)
  const [a] = await names(page)
  await page.route('**/nyxdiffusion/options', async (route: Route) => {
    const answer = await (await route.fetch()).json()
    return route.fulfill({ json: { ...answer, models: [a], merge: { can: true, ranks: [4, 256], rank: 32, loraWeights: [-2, 2], mostLoras: 8, folder: 'NyxDiffusion' } } })
  })
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => route.fulfill({ json: { items: [], next: null } }))
  // The page opens where it was.
  await open(page)
  await expect(current(page)).toHaveText('Merge')
  await expect(page.getByText('Only one checkpoint is here: two are needed.')).toBeVisible()
  await page.getByRole('tab', { name: 'Bake LoRA' }).click()
  await expect(page.getByRole('combobox', { name: 'Checkpoint', exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Checkpoint merge' }).click()
  await page.getByRole('button', { name: 'Open the Catalog' }).click()
  await expect(current(page)).toHaveText('Catalog')
})
