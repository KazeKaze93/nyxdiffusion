import { expect, test, type Page, type Route } from '@playwright/test'

import { choose, current, goTo, open } from './helpers'

// The Merge station: three tasks, the models as tiles with the share between them, results on
// one seed, and what the file will be before it is written. The fake engine cannot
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
      json: { files: Object.fromEntries(models.map((model) => [model, file])), folder: 'D:/models/checkpoints/NyxDiffusion', folders: ['NyxDiffusion', '', 'SDXL'], free: 100 * 1024 ** 3, taken: name === 'taken', ...about },
    })
  })
  await page.route('**/nyxdiffusion/merge/save', (route: Route) => {
    saved.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ status: 400, json: { error: 'Stopped here by the test.' } })
  })
  await open(page)
  // Each comparison is one picture of each, however many Generate makes.
  await goTo(page, 'Generate')
  await page.locator('aside [role=spinbutton]').first().fill('3')
  await goTo(page, 'Merge')
  await page.getByRole('region', { name: 'What comes out' }).getByLabel('Prompt').fill('a quiet harbour')
  return { sent, saved }
}
const names = async (page: Page) => ((await (await page.request.get('/nyxdiffusion/options')).json()) as { models: string[] }).models
const tileOf = (page: Page, label: string) => page.getByRole('button', { name: new RegExp(`^${label}: `) })
async function pickModel(page: Page, label: string, model: string) {
  await tileOf(page, label).click()
  await page.getByRole('list', { name: label, exact: true }).getByRole('button', { name: model, exact: true }).click()
}
const comparing = (page: Page) => page.getByRole('region', { name: 'What comes out' }).getByRole('button', { name: 'Compare', exact: true })

test('a merge: its shares, its results on one seed, the file it will be, and its name', async ({ page }) => {
  const { sent, saved } = await merging(page)
  const [a, b] = await names(page)
  const compare = comparing(page)
  await expect(compare).toBeDisabled()
  await pickModel(page, 'A', a)
  await pickModel(page, 'B', b)
  const models = page.getByRole('region', { name: 'The models' })
  const form = page.getByRole('region', { name: 'Save the model' })
  await models.getByRole('slider', { name: 'Share of B', exact: true }).press('ArrowRight')
  await expect(models.locator('[data-share]')).toHaveText('49% A · 51% B')
  await expect(models).toContainText('The new model is nearer to B')

  await compare.click()
  const row = page.getByRole('group', { name: 'A alone · 25% B · 50% B · 51% B · B alone' })
  await expect(row.getByRole('figure')).toHaveCount(5)
  await expect(row.getByRole('img')).toHaveCount(0)
  await expect(row.locator('img')).toHaveCount(5)
  expect(sent.map((one) => [one.model, one.merge?.ratio, one.count])).toEqual([[a, undefined, 1], [a, 0.25, 1], [a, 0.5, 1], [a, 0.51, 1], [b, undefined, 1]])
  expect(sent[0].seed).toBeGreaterThanOrEqual(0)
  // The prompt is Generate's own.
  expect(new Set(sent.map((one) => one.prompt))).toEqual(new Set(['a quiet harbour']))
  expect(new Set(sent.map((one) => one.seed)).size).toBe(1)
  // Still on the station; a picture opens large, with the others of its row beside it.
  await row.getByRole('button', { name: 'Open 50% B' }).click()
  await expect(page.getByRole('dialog', { name: 'Picture, large' })).toBeVisible()
  await page.keyboard.press('Escape')
  // [UI-056] The share of a picture that is liked is taken from under it.
  await expect(row.getByRole('figure').filter({ hasText: '51% B' })).toContainText('chosen')
  await row.getByRole('button', { name: 'Take 25% B' }).click()
  await expect(models.locator('[data-share]')).toHaveText('75% A · 25% B')
  await expect(row.getByRole('figure').filter({ hasText: '25% B' })).toContainText('chosen')

  // Each block with a share of its own: there is no one share to vary, or to set.
  await form.getByRole('button', { name: /^By blocks/ }).click()
  await form.getByRole('switch', { name: 'By blocks' }).click()
  await expect(models.getByRole('slider')).toHaveCount(0)
  await compare.click()
  await expect(page.getByRole('group', { name: 'A alone · Merge · B alone' }).locator('img')).toHaveCount(3)
  await form.getByRole('switch', { name: 'By blocks' }).click()

  await expect(form).toContainText('about 6.5 GB, 100.0 GB free')
  await expect(form.getByRole('combobox', { name: 'Precision' })).toContainText('fp16')
  // [UI-056] Twice the bytes a number, twice the file.
  await choose(page, form.getByRole('combobox', { name: 'Precision' }), /^fp32/)
  await expect(form).toContainText('about 13.0 GB')
  await choose(page, form.getByRole('combobox', { name: 'Folder' }), 'SDXL')
  const save = form.getByRole('button', { name: 'Save the checkpoint', exact: true })
  await form.getByLabel("The new checkpoint's name").fill('taken')
  await expect(form.getByRole('note')).toContainText('A file with this name is there already')
  await expect(save).toBeDisabled()
  await form.getByLabel("The new checkpoint's name").fill('mine')
  await expect(form.getByRole('note')).toHaveCount(0)
  await save.click()
  await expect(page.getByRole('alert')).toContainText('Stopped here by the test.')
  expect(saved[0]).toMatchObject({ name: 'mine', folder: 'SDXL', precision: 'fp32', merge: { a, b } })

  // The difference is written with the names of the checkpoints, once all three are chosen.
  await form.getByRole('button', { name: /^Method/ }).click()
  await form.getByRole('radio', { name: 'Add difference' }).click()
  await expect(models.locator('[data-formula]')).toHaveCount(0)
  await expect(tileOf(page, 'C: what B was trained from')).toBeVisible()
  await expect(compare).toBeDisabled()
})

test('baking: LoRAs with weights, one left out for now, before and after on one seed', async ({ page }) => {
  const { sent } = await merging(page, { free: 1024 })
  const [a, b] = await names(page)
  await pickModel(page, 'A', a)
  await pickModel(page, 'B', b)
  await page.getByRole('tab', { name: 'Bake a LoRA into a checkpoint' }).click()
  const form = page.getByRole('region', { name: 'The models' })
  const compare = comparing(page)
  await expect(tileOf(page, 'B')).toHaveCount(0)
  await expect(compare).toBeDisabled()
  await choose(page, form.getByRole('combobox', { name: 'Bake in a LoRA' }), 'style')
  await choose(page, form.getByRole('combobox', { name: 'Bake in a LoRA' }), 'eyes')
  await form.getByRole('switch', { name: 'Use eyes' }).click()
  await compare.click()
  await expect(page.getByRole('group', { name: / · With the LoRAs$/ }).locator('img')).toHaveCount(2)
  // The other checkpoint of the merge tab has no part in it.
  expect(sent.map((one) => [one.model, one.merge?.b, one.merge?.loras])).toEqual([[a, undefined, undefined], [a, '', [{ name: 'style', weight: 1 }]]])
  await expect(page.getByRole('region', { name: 'Save the model' }).getByRole('note')).toContainText('Not enough room on the disk')
  await form.getByRole('switch', { name: 'Use style' }).click()
  await expect(compare).toBeDisabled()
  // The other tab kept what it had.
  await page.getByRole('tab', { name: 'Mix two models' }).click()
  await expect(tileOf(page, 'B')).toHaveAccessibleName(`B: ${b.replace(/\.[^.]+$/, '')}`)
})

test('extracting: the size of the file by its rank, and the LoRA beside what it was taken from', async ({ page }) => {
  const { sent } = await merging(page)
  const [a, b] = await names(page)
  await page.route('**/nyxdiffusion/merge/extract', (route: Route) =>
    route.fulfill({
      json: { file: 'NyxDiffusion/style.safetensors', job: { id: 'x1', kind: 'lora_extract', state: 'done', total: 1, done: 1, progress: 1, error: '', pictures: [], sheet: '', notes: { file: 'NyxDiffusion/style.safetensors', kind: 'loras' } } },
    }),
  )
  await page.getByRole('tab', { name: 'Extract a LoRA' }).click()
  const form = page.getByRole('region', { name: 'Save the LoRA' })
  const compare = comparing(page)
  await pickModel(page, 'The checkpoint that was trained', a)
  await pickModel(page, 'The checkpoint it was trained from', b)
  await expect(form).toContainText('about 200 MB')
  await choose(page, form.getByRole('combobox', { name: 'Rank' }), '64')
  await expect(form).toContainText('about 400 MB')
  await expect(compare).toBeDisabled()
  await form.getByRole('button', { name: 'Extract the LoRA', exact: true }).click()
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
  await page.getByRole('tab', { name: 'Bake a LoRA into a checkpoint' }).click()
  await expect(tileOf(page, 'Checkpoint')).toBeVisible()
  await page.getByRole('tab', { name: 'Mix two models' }).click()
  await page.getByRole('button', { name: 'Open the Catalog' }).click()
  await expect(current(page)).toHaveText('Catalog')
})
