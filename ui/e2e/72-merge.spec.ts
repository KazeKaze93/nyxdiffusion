import { expect, test, type Page, type Route } from '@playwright/test'

import { choose, current, goTo, makeSheet, open, results, settled, sheets } from './helpers'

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
  // A comparison: one batch, a picture of each.
  await page.route('**/nyxdiffusion/matrix/beside', (route: Route) => {
    const body = route.request().postDataJSON() as { request: Sent; of: { label: string; model: string; merge?: Sent['merge'] }[] }
    sent.push(...body.of.map(({ model, merge }) => ({ ...body.request, model, merge })))
    return route.continue({ postData: JSON.stringify({ ...body, of: body.of.map(({ label, model }) => ({ label, model })) }) })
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
  await expect(row.locator('img')).toHaveCount(5, { timeout: 30_000 })
  expect(sent.map((one) => [one.model, one.merge?.ratio, one.count])).toEqual([[a, undefined, 1], [a, 0.25, 1], [a, 0.5, 1], [a, 0.51, 1], [b, undefined, 1]])
  const [row1] = (await sheets(page.request)) as unknown as { trial?: boolean; pictures: { params: { seed: number; compare: { at: number } } }[] }[]
  expect(row1.trial).toBe(true)
  expect(row1.pictures.map((one) => one.params.compare.at)).toEqual([0, 1, 2, 3, 4])
  expect(new Set(row1.pictures.map((one) => one.params.seed)).size).toBe(1)
  expect(row1.pictures[0].params.seed).toBeGreaterThanOrEqual(0)
  // The prompt is Generate's own.
  expect(new Set(sent.map((one) => one.prompt))).toEqual(new Set(['a quiet harbour']))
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

test('[MODEL-043] a trial merge kept by an older version is no part of the form after a start', async ({ page }) => {
  await page.route('**/nyxdiffusion/options', async (route: Route) => {
    const answer = await (await route.fetch()).json()
    return route.fulfill({ json: { ...answer, settings: { ...answer.settings, merge: { a: answer.models[1], b: answer.models[0], c: '', method: 'sum', ratio: 0.5, blocks: {}, clip: 0, loras: [] } } } })
  })
  const sent: Sent[] = []
  await page.route('**/nyxdiffusion/sheet', (route: Route) => {
    sent.push((route.request().postDataJSON() as { request: Sent }).request)
    return route.fulfill({ status: 400, json: { error: 'Stopped here by the test.' } })
  })
  await open(page)
  await goTo(page, 'Generate')
  const words = page.locator('aside').getByLabel('Prompt', { exact: true })
  await words.fill('a quiet harbour')
  await words.press('Control+Enter')
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0].merge).toBeUndefined()
})

test('[MODEL-044] a picture made on a merge says so, large and in a recipe of it', async ({ page }) => {
  await makeSheet(page.request, 'a merged harbour', 2)
  const [sheet] = await sheets(page.request)
  const merge = { a: 'one.safetensors', b: 'sub/two.safetensors', c: '', method: 'sum', ratio: 0.3, blocks: {}, clip: 0, loras: [{ name: 'style', weight: 0.7 }] }
  await page.route('**/nyxdiffusion/library*', async (route: Route) => {
    const answer = await (await route.fetch()).json()
    for (const one of answer.sheets ?? []) if (one.id === sheet.id) for (const picture of one.pictures) picture.params.merge = merge
    return route.fulfill({ json: answer })
  })
  // A click on the tile marks the picture, and the answer holds its record anew.
  await page.route('**/nyxdiffusion/mark', async (route: Route) => {
    const answer = await (await route.fetch()).json()
    answer.picture.params.merge = merge
    return route.fulfill({ json: answer })
  })
  const kept: { note?: string }[] = []
  await page.route('**/nyxdiffusion/recipes/from', (route: Route) => {
    kept.push(route.request().postDataJSON() as { note?: string })
    return route.continue()
  })
  await open(page)
  await results(page)
  const batch = page.locator(`[data-sheet="${sheet.id}"]`)
  await expect(batch).toBeVisible()
  await batch.locator('[data-tile]').first().dblclick()
  const large = page.getByRole('dialog', { name: 'Picture, large' })
  await expect(large).toBeVisible()
  await large.getByRole('button', { name: 'How it was made' }).click()
  await expect(page.getByRole('dialog', { name: 'How it was made' })).toContainText('one 70% + two 30%; LoRAs baked in: style 0.7')
  await large.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Save as a recipe' }).click()
  await expect(page.getByText('Its merge of checkpoints is not in it', { exact: false })).toBeVisible()
  expect(kept[0].note).toContain('one 70% + two 30%')
})

test('[MODEL-045] eps and v-prediction checkpoints put into one: warned of, and not refused', async ({ page }) => {
  const { sent } = await merging(page)
  const [a, b] = await names(page)
  let v: Record<string, boolean | null> = { [a]: false, [b]: true }
  await page.route('**/nyxdiffusion/merge/about', (route: Route) => {
    const { models } = route.request().postDataJSON() as { models: string[] }
    return route.fulfill({ json: { files: Object.fromEntries(models.map((model) => [model, { size: 1024 ** 3, precision: 'f16', v: v[model], loraSizes: {} }])), folder: 'D:/models', folders: ['NyxDiffusion'], free: 100 * 1024 ** 3, taken: false } })
  })
  const form = page.getByRole('region', { name: 'Save the model' })
  await pickModel(page, 'A', a)
  await expect(form.getByRole('note')).toHaveCount(0)
  await pickModel(page, 'B', b)
  await expect(form.getByRole('note')).toContainText('is a v-prediction checkpoint and')
  await expect(form.getByRole('button', { name: 'Save the checkpoint', exact: true })).toBeEnabled()
  await expect(comparing(page)).toBeEnabled()
  expect(sent).toEqual([])
  // Two of one kind, and one that cannot be read, are no reason.
  v = { [a]: true, [b]: true }
  await form.getByLabel("The new checkpoint's name").fill('mine')
  await expect(form.getByRole('note')).toHaveCount(0)
  // One that cannot be read: the answer for this very name is there before the page is looked at.
  v = { [a]: false, [b]: true }
  await form.getByLabel("The new checkpoint's name").fill('mine again')
  await expect(form.getByRole('note')).toHaveCount(1)
  v = { [a]: null, [b]: true }
  const told = page.waitForResponse((answer) => answer.url().endsWith('/merge/about') && answer.request().postDataJSON().name === 'mine too')
  await form.getByLabel("The new checkpoint's name").fill('mine too')
  await (await told).finished()
  await expect(form.getByRole('note')).toHaveCount(0)
})

test('[MODEL-089] a row of Compare is one batch: kept by its own line, and a picture that is gone says so', async ({ page, request }) => {
  await merging(page)
  const [a, b] = await names(page)
  await pickModel(page, 'A', a)
  await pickModel(page, 'B', b)
  const before = (await sheets(request)).map((one) => one.id)
  await comparing(page).click()
  const row = page.getByRole('group', { name: /^A alone · / })
  await expect(row.locator('img')).toHaveCount(5, { timeout: 30_000 })
  await settled(request)
  const all = (await sheets(request)) as unknown as { id: string; pictures: { id: string }[] }[]
  // One batch came, of five pictures; none of them is in work yet.
  expect(all.filter((one) => !before.includes(one.id)).map((one) => one.id)).toEqual([all[0].id])
  expect(all[0].pictures).toHaveLength(5)
  const inWork = async () => {
    const { tray } = (await (await request.get('/nyxdiffusion/library')).json()) as { tray: { id: string }[] }
    return all[0].pictures.filter((one) => tray.some((picked) => picked.id === one.id)).length
  }
  expect(await inWork()).toBe(0)
  const place = page.getByRole('region', { name: 'What comes out' })
  await place.getByRole('button', { name: 'Pin beside the new ones' }).click()
  await expect(place.getByRole('button', { name: 'Unpin' })).toBeVisible()
  await place.getByRole('button', { name: 'Unpin' }).click()
  await place.getByRole('button', { name: /^Batch: / }).click()
  await expect(page.getByRole('menuitem', { name: 'Generate again with new seeds' })).toBeDisabled()
  await page.getByRole('menuitem', { name: 'Pick all pictures' }).click()
  await expect.poll(inWork).toBe(5)
  // Results name it, with what each picture was made of.
  await goTo(page, 'Generate')
  await results(page)
  const block = page.locator(`[data-sheet="${all[0].id}"]`)
  await expect(block).toContainText('Compare · seed')
  await expect(block.locator('figcaption').first()).toHaveText('A alone')
  // Deleted since: said, in its place; nothing waits.
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    const batch = json.sheets.find((one: { id: string }) => one.id === all[0].id)
    batch.pictures.splice(1, 1)
    batch.gone = [[1, 0, 0]]
    await route.fulfill({ response: answer, json })
  })
  // Of the next row no file opens at all.
  await page.route(/\/image\//, (route) => (all[0].pictures.some((one) => route.request().url().includes(one.id)) ? route.continue() : route.fulfill({ status: 404, body: '' })))
  await goTo(page, 'Merge')
  await comparing(page).click()
  await expect(row).toHaveCount(2)
  await expect(row.first().getByText('No longer here')).toHaveCount(5)
  await expect(row.last().getByRole('figure').nth(1)).toContainText('No longer here')
  await expect(row.last()).not.toContainText('waiting')
  await expect(row.last().locator('img')).toHaveCount(4)
})

test('[MODEL-108] a comparison goes off the screen by its menu and comes back; one that failed is not shown as being made', async ({ page, request }) => {
  await merging(page)
  const [a, b] = await names(page)
  await pickModel(page, 'A', a)
  await pickModel(page, 'B', b)
  const row = page.getByRole('group', { name: /^A alone \u00b7 / })
  const place = page.getByRole('region', { name: 'What comes out' })
  await comparing(page).click()
  await expect(row.locator('img')).toHaveCount(5, { timeout: 30_000 })
  await settled(request)
  await place.getByRole('button', { name: /^Batch: / }).click()
  await page.getByRole('menuitem', { name: 'Take off this screen' }).click()
  await expect(row).toHaveCount(0)
  await place.getByRole('button', { name: 'Show the 1 cleared batch again' }).click()
  await expect(row.locator('img')).toHaveCount(5, { timeout: 30_000 })
  // The next one as it stands half-way: the first failed, the second is there, the third is half made.
  let sheet = ''
  page.on('response', (answer) => void (answer.url().endsWith('/matrix/beside') && answer.json().then((json: { sheet: string }) => (sheet = json.sheet))))
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    for (const job of json.jobs) if (job.sheet === sheet) Object.assign(job, { state: 'running', done: 1, total: 5, progress: 0.3, notes: { failed: 1 } })
    await route.fulfill({ response: answer, json })
  })
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    const mine = json.sheets.find((one: { id: string }) => one.id === sheet)
    if (mine) mine.pictures = mine.pictures.filter((one: { params: { compare: { at: number } } }) => one.params.compare.at === 1)
    await route.fulfill({ response: answer, json })
  })
  await comparing(page).click()
  await expect(row).toHaveCount(2)
  const tiles = row.first().getByRole('figure')
  await expect(tiles.nth(2)).toContainText('50%')
  await expect(tiles.nth(0)).toContainText('Failed')
  await expect(tiles.nth(3)).toContainText('waiting')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

/** The first model of the page as an Anima of 2.9B, beside one in a GGUF file, with a LoRA that does not say which Anima it is for and one of SDXL. */
async function anima(page: Page, about: Record<string, unknown> = {}) {
  const made = await merging(page, about)
  const [, whole] = await names(page)
  const own = { steps: 30, cfg: 4, sampler: 'euler', scheduler: 'simple', width: 1024, height: 1024, family: 'anima', blocks: 40 }
  await page.route('**/nyxdiffusion/options', async (route: Route) => {
    const answer = await (await route.fetch()).json()
    return route.fulfill({ json: { ...answer, models: [...answer.models, 'nyx.safetensors', 'small.gguf'], modelDefaults: { 'nyx.safetensors': own, 'small.gguf': own }, loras: ['style', 'eyes', 'words'], merge: { can: true, ranks: [4, 256], rank: 32, loraWeights: [-2, 2], mostLoras: 8, folder: 'NyxDiffusion' } } })
  })
  await page.route('**/nyxdiffusion/models?kind=loras*', async (route: Route) => {
    const body = await (await route.fetch()).json()
    const [first] = body.models
    const entry = (name: string, base: string, blocks: number | null) => ({ ...first, name, file: `${name}.safetensors`, base, blocks, line: '', picture: '' })
    return route.fulfill({ json: { ...body, models: [entry('style', 'Anima', 0), entry('eyes', 'SDXL', null), entry('words', 'Anima', 28)] } })
  })
  await open(page)
  await expect(current(page)).toHaveText('Merge')
  return { ...made, whole }
}

test('[MODEL-237] LoRAs are baked into an Anima model: those for it, for which Anima, and nothing else is offered', async ({ page }) => {
  const { sent, saved, whole } = await anima(page, { words: ['words'] })
  // Mixing: Anima is not in the list, and the page says so.
  await expect(page.locator('[data-anima-only]')).toContainText('mixing two of them or extracting a LoRA is not possible yet')
  await tileOf(page, 'A').click()
  await expect(page.getByRole('list', { name: 'A', exact: true }).getByRole('button', { name: 'nyx.safetensors' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await pickModel(page, 'A', whole)
  await page.getByRole('tab', { name: 'Bake a LoRA into a checkpoint' }).click()
  await expect(page.locator('[data-anima-only]')).toHaveCount(0)
  const form = page.getByRole('region', { name: 'The models' })
  const file = page.getByRole('region', { name: 'Save the model' })
  await choose(page, form.getByRole('combobox', { name: 'Bake in a LoRA' }), 'eyes')

  // Its LoRAs are a list of their own: those of the other checkpoint stay with it.
  await tileOf(page, 'Checkpoint').click()
  await expect(page.getByRole('list', { name: 'Checkpoint', exact: true }).getByRole('button', { name: 'small.gguf' })).toHaveCount(0)
  await page.getByRole('button', { name: 'nyx.safetensors', exact: true }).click()
  await expect(form.getByRole('group', { name: 'eyes' })).toHaveCount(0)
  await expect(form).toContainText('GGUF files are not in the list')
  await form.getByRole('combobox', { name: 'Bake in a LoRA' }).click()
  await expect(page.getByRole('option', { name: 'eyes' })).toHaveCount(0)
  await page.getByRole('option', { name: 'style' }).click()
  await choose(page, form.getByRole('combobox', { name: 'Bake in a LoRA' }), 'words')
  await expect(form.getByRole('group', { name: 'words' }).locator('[data-anima]')).toContainText('puts it on the matching blocks')
  const style = form.getByRole('group', { name: 'style' })
  await expect(style.locator('[data-anima]')).toContainText('does not say')
  // The words have the width of the row, not what a field beside them leaves.
  const [words, row] = await Promise.all([style.locator('[data-anima]').boundingBox(), style.boundingBox()])
  expect(words!.width).toBeGreaterThan(row!.width * 0.7)
  await choose(page, style.getByRole('combobox', { name: 'Made for' }), 'Anima 2B')
  await expect(style.locator('[data-anima]')).toContainText('puts it on the matching blocks')

  // Generate is set up for another model: said before the pictures are asked for.
  await expect(page.getByRole('region', { name: 'What comes out' }).getByRole('note')).toContainText('Choose an Anima model there first')
  await expect(file.getByRole('note')).toContainText('The text encoder layers of words are left out')
  await comparing(page).click()
  const loras = [{ name: 'style', weight: 1, made: '2B' }, { name: 'words', weight: 1 }]
  await expect.poll(() => sent.map((one) => [one.model, one.merge?.a, one.merge?.loras])).toEqual([['nyx.safetensors', undefined, undefined], ['nyx.safetensors', 'nyx.safetensors', loras]])
  await file.getByRole('button', { name: 'Save the checkpoint', exact: true }).click()
  await expect.poll(() => saved.length).toBe(1)
  expect(saved[0]).toMatchObject({ name: 'nyx-baked', merge: { a: 'nyx.safetensors', b: '', loras } })

  // Back at mixing, the first model is the one chosen there.
  await page.getByRole('tab', { name: 'Mix two models' }).click()
  await expect(tileOf(page, 'A')).toHaveAccessibleName(`A: ${whole.replace(/\.[^.]+$/, '')}`)
  await page.getByRole('tab', { name: 'Bake a LoRA into a checkpoint' }).click()
  await pickModel(page, 'Checkpoint', whole)
  await expect(form.getByRole('group', { name: 'eyes' })).toBeVisible()
})

test('[MODEL-238] an Anima file of packed numbers is not baked into, and the page says why', async ({ page }) => {
  await anima(page, { files: { 'nyx.safetensors': { size: 3 * 1024 ** 3, precision: 'f8_e4m3', loraSizes: {} } } })
  await page.getByRole('tab', { name: 'Bake a LoRA into a checkpoint' }).click()
  await pickModel(page, 'Checkpoint', 'nyx.safetensors')
  await choose(page, page.getByRole('region', { name: 'The models' }).getByRole('combobox', { name: 'Bake in a LoRA' }), 'style')
  const file = page.getByRole('region', { name: 'Save the model' })
  await expect(file.getByRole('note')).toContainText('take the full file of the same model')
  await expect(file.getByRole('button', { name: 'Save the checkpoint', exact: true })).toBeDisabled()
  // The pictures of it could not be made either.
  await expect(comparing(page)).toBeDisabled()
})
