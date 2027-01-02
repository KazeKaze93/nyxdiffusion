import { expect, test, type Page } from '@playwright/test'

import { choose, current, goTo, makeSheet, notice, open, settled, sheets } from './helpers'

// Remarks 31–33: the library sorted, grouped, sized, captioned, selected and exported; a recipe
// that holds what was chosen, used in parts, updated, copied, and says what it lacks here;
// Statistics by time, checkpoint and source, whose rows open their pictures in the library.

const search = (page: Page) => page.getByRole('search', { name: 'Search the library' })
const tiles = (page: Page) => page.locator('[data-found]')
const ids = (page: Page) => tiles(page).evaluateAll((found) => found.map((one) => one.getAttribute('data-found')))
const card = (page: Page, name: string) => page.locator('article').filter({ has: page.locator(`input[value="${name}"]`) })

async function library(page: Page, words: string, count: number) {
  await open(page)
  await goTo(page, 'Library')
  // The search goes out once typing has paused: its answer, not the whole library, is what is counted.
  const answered = page.waitForResponse((answer) => answer.url().endsWith('/library/search') && answer.request().postDataJSON().words === words)
  await search(page).getByRole('textbox', { name: 'Prompt' }).fill(words)
  await answered
  await expect(tiles(page)).toHaveCount(count)
}

test('sorted, grouped by batch, sized by the wheel, captions chosen; kept for the next time', async ({ page, request }) => {
  await makeSheet(request, 'a brass kettle, first', 2)
  await makeSheet(request, 'a brass kettle, second', 3)
  await library(page, 'brass kettle', 5)
  const newest = await ids(page)
  await choose(page, page.getByRole('combobox', { name: 'Sort' }), 'Oldest first')
  await expect.poll(() => ids(page)).toEqual([...newest].reverse())
  await choose(page, page.getByRole('combobox', { name: 'Groups' }), 'By batch')
  await expect(page.getByRole('region', { name: 'a brass kettle, first' }).locator('[data-found]')).toHaveCount(2)
  await expect(page.getByRole('region', { name: 'a brass kettle, second' }).locator('[data-found]')).toHaveCount(3)

  // Ctrl and the wheel: one size a notch, and it stops at the last.
  const size = (name: string) => page.getByRole('group', { name: 'Size of the tiles' }).getByRole('button', { name, exact: true })
  await expect(size('M')).toHaveAttribute('aria-pressed', 'true')
  const wide = (await tiles(page).first().boundingBox())!.width
  await tiles(page).first().hover()
  await page.keyboard.down('Control')
  for (let notch = 0; notch < 4; notch++) await page.mouse.wheel(0, -100)
  await expect(size('XL')).toHaveAttribute('aria-pressed', 'true')
  expect((await tiles(page).first().boundingBox())!.width).toBeGreaterThan(wide * 1.8)
  await page.mouse.wheel(0, 100)
  await page.keyboard.up('Control')
  await expect(size('L')).toHaveAttribute('aria-pressed', 'true')

  // By itself: the seed, the checkpoint, the time. Chosen: only what was chosen.
  const line = tiles(page).first().locator('p')
  await expect(line).toHaveText(/^seed \d+ · .+ · .+\d\d:\d\d/)
  await page.getByRole('button', { name: 'Thumbnail details' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Size' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Steps and CFG' }).click()
  await expect(line).toHaveText(/^\d+ × \d+ · \d+ steps · CFG [\d.]+$/)
  await page.keyboard.press('Escape')

  await open(page)
  await expect(page.getByRole('combobox', { name: 'Sort' })).toHaveText('Oldest first')
  await expect(page.getByRole('combobox', { name: 'Groups' })).toHaveText('By batch')
  await expect(size('L')).toHaveAttribute('aria-pressed', 'true')
  // The search is not kept: the oldest of the whole library may be one of another test, with no seed.
  await search(page).getByRole('textbox', { name: 'Prompt' }).fill('brass kettle')
  await expect(tiles(page)).toHaveCount(5)
  await expect(tiles(page).first().locator('p')).toHaveText(/ × /)
  await page.getByRole('button', { name: 'Thumbnail details' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Automatic' }).click()
  await expect(tiles(page).first().locator('p')).toHaveText(/^seed /)
})

test('more filters: each in use is a chip taken off by itself; Reset all takes every one off', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  for (const [width, height, steps] of [[768, 512, 11], [512, 768, 12]])
    expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a tin robot', count: 2, width, height, steps, seed: 500 + steps, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  await library(page, 'tin robot', 4)
  const form = search(page)
  await choose(page, form.getByRole('combobox', { name: 'Orientation' }), 'Landscape')
  await expect(tiles(page)).toHaveCount(2)
  await form.getByRole('textbox', { name: 'Steps' }).fill('12')
  await expect(page.getByText('No saved picture matches.').first()).toBeVisible()
  await form.getByRole('button', { name: 'Clear the filter Orientation' }).click()
  await expect(tiles(page)).toHaveCount(2)
  await form.getByRole('textbox', { name: 'Seed' }).fill('512')
  await expect(tiles(page)).toHaveCount(1)

  // [LIB-001] Folded, the column names what is in use over the pictures, each taken off there;
  // a small window starts with it folded, a wide one as it was left.
  const used = page.getByRole('group', { name: 'Filters in use' })
  const column = page.getByRole('button', { name: /^Filters/ })
  await expect(used).toHaveCount(0)
  await column.click()
  await expect(form).toHaveCount(0)
  await expect(used.getByRole('button', { name: 'Clear the filter Seed' })).toHaveText(/512/)
  await used.getByRole('button', { name: 'Clear the filter Seed' }).click()
  await expect(tiles(page)).toHaveCount(2)
  await column.click()
  await expect(form.getByRole('textbox', { name: 'Steps' })).toHaveValue('12')
  await page.setViewportSize({ width: 1000, height: 700 })
  await expect(form).toHaveCount(0)
  await expect(tiles(page)).toHaveCount(2)
  await column.click()
  await expect(form).toBeVisible()
  await page.setViewportSize({ width: 1600, height: 1000 })
  await form.getByRole('button', { name: 'Reset all' }).click()
  await expect(form.getByRole('button', { name: 'Reset all' })).toHaveCount(0)
  await expect(search(page).getByRole('textbox', { name: 'Prompt' })).toHaveValue('')
  await expect.poll(() => tiles(page).count()).toBeGreaterThanOrEqual(4)
})

test('selecting is not picking: Ctrl, Shift, Ctrl+A, Esc; the selected or all found are exported', async ({ page, request }) => {
  await makeSheet(request, 'a paper crane', 5)
  await library(page, 'paper crane', 5)
  const open_ = (index: number) => tiles(page).nth(index).getByRole('button', { name: /press to open$/ })
  const boxes = page.getByRole('checkbox', { name: 'Select', checked: true })
  await expect(page.getByRole('button', { name: 'Export all found (5)' })).toBeVisible()
  await open_(1).click({ modifiers: ['Control'] })
  await expect(boxes).toHaveCount(1)
  await open_(3).click({ modifiers: ['Shift'] })
  await expect(boxes).toHaveCount(3)
  await open_(2).click({ modifiers: ['Control'] })
  await expect(boxes).toHaveCount(2)
  // Nothing was opened or picked by it.
  await expect(page.getByRole('dialog', { name: 'Picture, large' })).toHaveCount(0)
  expect((await sheets(request))[0].pictures.some((one) => (one as { picked?: boolean }).picked)).toBe(false)

  // The export takes just the two; the arrows go through them, the names are told before.
  await page.getByRole('button', { name: 'Export selected (2)' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Export 2 pictures' })).toBeVisible()
  const size = dialog.locator('[data-export-size]')
  await expect(size).toHaveText(/^1 of 2 · \d+ × \d+ px$/)
  const first = await dialog.getByRole('img').getAttribute('src')
  await dialog.getByRole('heading', { name: 'Export 2 pictures' }).click()
  // The preview is of the picture the arrow led to.
  const second = page.waitForRequest((asked) => asked.url().includes('/export/preview'))
  await page.keyboard.press('ArrowRight')
  await expect(size).toHaveText(/^2 of 2/)
  const chosen = (await tiles(page).evaluateAll((found) => found.filter((one) => one.querySelector('[role=checkbox][aria-checked=true]')).map((one) => one.getAttribute('data-found'))))
  expect(chosen).toHaveLength(2)
  expect(JSON.stringify((await second).postDataJSON())).toContain(chosen[1]!)
  await expect(dialog.getByRole('img')).not.toHaveAttribute('src', first!)
  await page.keyboard.press('ArrowRight')
  await expect(size).toHaveText(/^1 of 2/)
  const names = dialog.locator('[data-export-names]')
  await dialog.getByRole('textbox', { name: 'File names' }).fill('crane')
  await expect(names).toHaveText('crane.png · 1 file numbered: the name is taken')
  await dialog.getByRole('group', { name: 'Variables' }).getByRole('button', { name: '{index}' }).click()
  await expect(dialog.getByRole('textbox', { name: 'File names' })).toHaveValue('crane_{index}')
  await expect(names).toHaveText('crane_001.png')
  // In a field the arrows are the field's.
  await dialog.getByRole('textbox', { name: 'File names' }).press('ArrowLeft')
  await expect(size).toHaveText(/^1 of 2/)

  // A ready preset sets several at once; one's own is kept, used again and deleted.
  const presets = dialog.getByRole('group', { name: 'Presets' })
  await presets.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(dialog.getByRole('radio', { name: 'JPEG' })).toHaveAttribute('aria-checked', 'true')
  await expect(dialog.getByRole('radio', { name: 'Remove them' })).toHaveAttribute('aria-checked', 'true')
  await presets.getByRole('button', { name: 'Save…' }).click()
  await presets.getByRole('textbox', { name: 'Name of the preset' }).fill('Cranes')
  await page.keyboard.press('Enter')
  await presets.getByRole('button', { name: 'Original', exact: true }).click()
  await expect(dialog.getByRole('radio', { name: 'PNG' })).toHaveAttribute('aria-checked', 'true')
  await presets.getByRole('button', { name: 'Cranes', exact: true }).click()
  await expect(dialog.getByRole('radio', { name: 'JPEG' })).toHaveAttribute('aria-checked', 'true')
  await presets.getByRole('button', { name: 'Delete the preset Cranes' }).click()
  await expect(presets.getByRole('button', { name: 'Cranes', exact: true })).toHaveCount(0)
  await presets.getByRole('button', { name: 'Original', exact: true }).click()
  await dialog.getByRole('textbox', { name: 'File names' }).fill('{seed}')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  // Esc lets the selection go; Ctrl+A takes all, but in a field it is the field's.
  await expect(boxes).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(boxes).toHaveCount(0)
  await search(page).getByRole('textbox', { name: 'Prompt' }).press('Control+a')
  await expect(boxes).toHaveCount(0)
  await tiles(page).first().locator('p').click()
  await page.keyboard.press('Control+a')
  await expect(boxes).toHaveCount(5)
  // Another search starts without a selection.
  await search(page).getByRole('textbox', { name: 'Prompt' }).fill('crane')
  await expect(boxes).toHaveCount(0)
})

test('all found are exported, also those the page has not shown yet; versions open from the tile', async ({ page, request }) => {
  await makeSheet(request, 'a row of tulips', 3)
  const [one] = (await sheets(request))[0].pictures
  expect((await request.post('/nyxdiffusion/mark', { data: { id: one.id, picked: true } })).ok()).toBe(true)
  expect((await request.post('/nyxdiffusion/finish', { data: { ids: [one.id] } })).ok()).toBe(true)
  await settled(request)
  // Only the first of the three on the page.
  await page.route('**/nyxdiffusion/library/search', async (route) => {
    const asked = route.request().postDataJSON()
    await route.continue({ postData: JSON.stringify(asked.ids ? asked : { ...asked, limit: 1 }) })
  })
  await library(page, 'row of tulips', 1)
  await page.getByRole('button', { name: 'Export all found (3)' }).click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Export 3 pictures' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await search(page).getByRole('radio', { name: 'Picked' }).click()
  const tile = page.locator(`[data-found="${one.id}"]`)
  await tile.getByRole('button', { name: '2 versions: open them' }).click()
  await expect(page.getByRole('dialog', { name: 'Picture, large' })).toContainText('2 / 2')
})

test('a recipe holds what was chosen, is used in parts, updated and copied', async ({ page, request }) => {
  for (const { id } of (await (await request.get('/nyxdiffusion/recipes')).json()).recipes) await request.post('/nyxdiffusion/recipes/delete', { data: { id } })
  await open(page)
  await goTo(page, 'Recipes')
  const empty = page.getByRole('status').filter({ hasText: 'No recipes yet' })
  await expect(empty.getByRole('button', { name: 'Save the current request' })).toBeDisabled()
  await expect(empty.getByRole('button', { name: 'Import a recipe' })).toBeEnabled()
  await goTo(page, 'Generate')
  const prompt = page.locator('aside').getByLabel('Prompt', { exact: true })
  await prompt.fill('a clay whistle')
  await goTo(page, 'Recipes')
  const holds = page.getByRole('group', { name: 'What it holds' })
  await expect(holds.getByRole('checkbox', { name: 'Prompts and LoRAs' })).toBeChecked()
  await holds.getByRole('checkbox', { name: 'Hires fix' }).uncheck()
  // Only the prompt and the settings: a seed, a checkpoint or styles may stay in the form from
  // the tests before, and there is no box for what the form does not have.
  for (const box of await holds.getByRole('checkbox').all()) {
    const wanted = (await box.getAttribute('aria-label')) ?? (await box.evaluate((node) => (node as unknown as { labels?: { textContent: string }[] }).labels?.[0]?.textContent ?? ''))
    if (!/^(Prompts and LoRAs|Generation settings)/.test(wanted)) await box.uncheck()
  }
  await empty.getByRole('button', { name: 'Save the current request' }).click()
  const saved = card(page, 'Recipe')
  await expect(saved).toContainText('a clay whistle')
  await expect(saved).toContainText('Generation settings')
  await expect(saved.locator('dt', { hasText: 'Hires fix' })).toHaveCount(0)
  const recipe = async () => (await (await request.get('/nyxdiffusion/recipes')).json()).recipes[0]
  expect((await recipe()).finish).toBeUndefined()
  expect((await recipe()).parts).toEqual(['prompt', 'settings'])

  // Only its settings over a new prompt.
  const steps = (await recipe()).request.steps
  await goTo(page, 'Generate')
  await prompt.fill('a glass bell')
  await goTo(page, 'Recipes')
  const parts = saved.getByRole('group', { name: 'Use parts' })
  await expect(parts.getByRole('button', { name: 'Use the chosen' })).toBeDisabled()
  await parts.getByRole('checkbox', { name: 'Generation settings' }).check()
  await parts.getByRole('button', { name: 'Use the chosen' }).click()
  await expect(current(page)).toHaveText('Generate')
  await expect(prompt).toHaveValue('a glass bell')

  // Updated from what the form has now: the parts it holds, its name and its day stay.
  const before = await recipe()
  await goTo(page, 'Recipes')
  await saved.getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Update from the current settings' }).click()
  await expect(saved).toContainText('a clay whistle')
  await saved.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(saved).toContainText('a glass bell')
  const after = await recipe()
  expect([after.id, after.name, after.created, after.parts, after.request.steps]).toEqual([before.id, before.name, before.created, before.parts, steps])

  // All of it, over what the form has.
  await goTo(page, 'Generate')
  await prompt.fill('something else')
  await goTo(page, 'Recipes')
  await saved.getByRole('button', { name: 'Use', exact: true }).click()
  await expect(prompt).toHaveValue('a glass bell')
  await goTo(page, 'Recipes')
  await saved.getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Duplicate' }).click()
  // [RECIPE-001] Rows of a table: one is unfolded at a time, by its arrow or a click beside its parts.
  await card(page, 'Recipe (copy)').getByRole('button', { name: 'What it holds' }).click()
  await expect(card(page, 'Recipe (copy)')).toContainText('a glass bell')
  await expect(saved.getByRole('button', { name: 'What it holds' })).toHaveAttribute('aria-expanded', 'false')
  await card(page, 'Recipe (copy)').getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await card(page, 'Recipe (copy)').getByRole('button', { name: 'Keep' }).click()
  await expect(card(page, 'Recipe (copy)')).toBeVisible()
  await card(page, 'Recipe (copy)').getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await card(page, 'Recipe (copy)').getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page.locator('article')).toHaveCount(1)
})

test('[ADDON-031] a recipe names the add-on it needs beside its files, in the list and as its file is read', async ({ page }) => {
  await open(page)
  await goTo(page, 'Recipes')
  await page.locator('aside input[type="file"]').setInputFiles({
    name: 'x.nyxd.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ kind: 'nyxdiffusion-recipe', name: 'With an add-on', request: { prompt: 'a park', steps: 20, cards: [], sampling: { 'far-kit:glow': { s: 1 } } } })),
  })
  const window = page.getByRole('dialog', { name: 'Recipe from a file' })
  await expect(window).toContainText('1 of 1 missing here')
  await expect(window.locator('[data-file="missing"]')).toContainText(/Add-on\s*far-kit\s*not installed, or switched off/)
  await window.getByRole('button', { name: 'Save to recipes' }).click()
  const row = card(page, 'With an add-on')
  await expect(row).toContainText('1 of 1 missing here')
  await expect(row.getByRole('region', { name: 'What it needs' }).locator('[data-need="missing"]')).toContainText(/Add-on\s*far-kit\s*not installed, or switched off/)
  await page.request.post('/nyxdiffusion/recipes/delete', { data: { id: (await (await page.request.get('/nyxdiffusion/recipes')).json()).recipes.find((one: { name: string }) => one.name === 'With an add-on').id } })
})

test('an imported recipe says what is here and what is missing; a checkpoint is changed to one that is', async ({ page, request }) => {
  const { models, settings } = await (await request.get('/nyxdiffusion/options')).json()
  await request.post('/nyxdiffusion/recipes/save', { data: { name: 'All here', note: '', request: { ...settings, prompt: 'x', cards: [], refs: [] }, finish: null, axes: null } })
  await open(page)
  await goTo(page, 'Recipes')
  const file = (name: string, model: string) => ({
    name: 'x.nyxd.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ kind: 'nyxdiffusion-recipe', name, request: { prompt: 'a park <lora:not_here_at_all:0.8>', model, steps: 20, cards: [] } })),
  })
  await page.locator('aside input[type="file"]').setInputFiles(file('From a friend', 'folder/unknownXL.safetensors'))
  await page.getByRole('dialog', { name: 'Recipe from a file' }).getByRole('button', { name: 'Save to recipes' }).click()
  const needs = card(page, 'From a friend').getByRole('region', { name: 'What it needs' })
  await expect(needs).toContainText('2 of 2 missing here')
  await expect(needs.locator('[data-need="missing"]')).toHaveCount(2)
  await expect(needs).toContainText('not_here_at_all')
  await expect(needs).toContainText('left out')
  await needs.getByRole('combobox', { name: 'Use another instead of unknownXL' }).click()
  await page.getByRole('option').first().click()
  await expect(needs).toContainText('1 of 2 missing here')
  const kept = (await (await request.get('/nyxdiffusion/recipes')).json()).recipes.find((one: { name: string }) => one.name === 'From a friend')
  expect(models).toContain(kept.request.model)
  // Later only what is missing is said, and nothing on a recipe that has it all.
  await open(page)
  await expect(card(page, 'From a friend')).toContainText('1 of 2 missing here')
  await card(page, 'From a friend').getByRole('button', { name: 'What it holds' }).click()
  await expect(needs.locator('[data-need]')).toHaveCount(1)
  await card(page, 'All here').getByRole('button', { name: 'What it holds' }).click()
  await expect(card(page, 'All here')).toContainText('Everything it needs is here')
  await expect(card(page, 'All here').getByRole('region', { name: 'What it needs' })).toHaveCount(0)
})

test('Statistics: numbers ascending, two rates, a bar opens its pictures in the library', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  // Values no other test makes: the library is shared with those that ran before.
  for (const cfg of [9.3, 3.3, 12.3])
    expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: `cfg ${cfg} teacups`, count: 4, cfg, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  const three = (await sheets(request)).find((sheet) => (sheet.pictures[0] as unknown as { params: { cfg: number } }).params.cfg === 3.3)!.pictures
  // The most picked comes first from the engine; the table goes by the number all the same.
  const twelve = (await sheets(request)).find((sheet) => (sheet.pictures[0] as unknown as { params: { cfg: number } }).params.cfg === 12.3)!.pictures
  for (const picture of twelve.slice(0, 3)) await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })
  await request.post('/nyxdiffusion/mark', { data: { id: three[0].id, picked: true } })
  await request.post('/nyxdiffusion/mark', { data: { id: three[1].id, rejected: true } })
  await open(page)
  await goTo(page, 'Statistics')
  const part = page.getByRole('region', { name: 'CFG', exact: true })
  // Every value, where the library of the tests before has more of them than there is room for bars.
  const all = part.getByRole('button', { name: /^Show all/ })
  await expect(part).toBeVisible()
  if (await all.count()) await all.click()
  const bar = (cfg: string) => part.locator(`[data-bar="${cfg}"]`).or(part.locator('tbody tr').filter({ has: page.getByRole('button', { name: `Show in the library: ${cfg}`, exact: true }) }))
  const values = () => part.locator('[data-bar], tbody tr').evaluateAll((found) => found.map((one) => Number(one.getAttribute('data-bar') ?? one.querySelector('td')!.textContent)))
  const says = async (cfg: string) => (await bar(cfg).getAttribute('title')) ?? (await bar(cfg).getAttribute('aria-label'))
  await expect.poll(async () => (await values()).length).toBeGreaterThan(1)
  expect(await values()).toEqual([...(await values())].sort((a, b) => a - b))
  await expect.poll(() => says('3.3')).toMatch(/4 made, 1 picked, 1 rejected, 2 not rated\. Picked of all: 25 %$/)
  await page.getByRole('radio', { name: 'Picked of rated' }).click()
  await expect.poll(() => says('3.3')).toMatch(/Picked of rated: 50 %$/)
  // Nothing marked either way is no data, not 0 %.
  expect(await says('9.3')).toMatch(/Picked of rated: No data$/)

  // Only plots: none so far with these settings, the filters stay on the page.
  await page.getByRole('radio', { name: 'Today' }).click()
  await expect(bar('3.3')).toHaveCount(1)
  await bar('3.3').click()
  await expect(current(page)).toHaveText('Library')
  await expect(tiles(page)).toHaveCount(4)
  await expect(search(page).getByRole('textbox', { name: 'CFG' })).toHaveValue(/^3\.3/)
  await expect(page.getByRole('button', { name: 'Clear the filter CFG' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Clear the filter Date' })).toBeVisible()
  // [STATS-002] Imported pictures are not counted, so they are not shown either.
  await expect(search(page).getByRole('combobox', { name: 'Made with' })).toHaveText('Made here')
  // Opened from the rail, the library is whole again.
  await goTo(page, 'Statistics')
  await goTo(page, 'Library')
  await expect(search(page).getByRole('button', { name: /^Clear the filter/ })).toHaveCount(0)
  await expect(notice(page)).toHaveCount(0)
})

test('Statistics: a category in capitals is written as everywhere on the page', async ({ page }) => {
  await page.route(/\/nyxdiffusion\/stats/, async (route) => {
    const answer = await (await route.fetch()).json()
    answer.cards = [{ source: 'styles_x.csv', name: 'HAIR_COLOUR_Red', title: 'Red', category: 'HAIR_COLOUR', count: 4, made: 4, picked: 1, rejected: 0 }]
    await route.fulfill({ json: { ...answer, pictures: 4, all: { models: [], sources: [], ...answer.all, pictures: 4 } } })
  })
  await open(page)
  await goTo(page, 'Statistics')
  await expect(page.locator('tr').filter({ hasText: 'Red' })).toContainText('Hair colour ·')
  await expect(page.getByText('HAIR_COLOUR')).toHaveCount(0)
})

test('[RECIPE-026] Undo after Use of a recipe gives back the whole form: checkpoint, size, regions, ControlNet, Hires fix and the plot', async ({ page, request }) => {
  const added = await request.post('/nyxdiffusion/references/add?name=undo.png', { data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') })
  expect(added.ok()).toBe(true)
  const ref = ((await added.json()) as { card: { id: string } }).card.id
  await open(page)
  /** Everything of the form, as a recipe of it would be saved. */
  const form = async () => {
    await goTo(page, 'Recipes')
    const sent = page.waitForRequest((asked) => asked.url().endsWith('/recipes/save'))
    for (const box of await page.getByRole('group', { name: 'What it holds' }).getByRole('checkbox').all()) if (await box.isEnabled()) await box.check()
    await page.getByRole('button', { name: /^Save (as a recipe|the current request)$/ }).last().click()
    const { request: whole, finish, axes } = (await sent).postDataJSON() as { request: Record<string, unknown>; finish: Record<string, unknown>; axes: unknown }
    await expect(notice(page)).toContainText('Saved the recipe')
    await goTo(page, 'Generate')
    return { whole: { ...whole, recipe: undefined }, finish, axes }
  }
  await goTo(page, 'Generate')
  await page.locator('aside').getByLabel('Prompt', { exact: true }).fill('a jug')
  const { whole, finish } = await form()
  const options = (await (await request.get('/nyxdiffusion/options')).json()) as { controls: { types: Record<string, { models: string[] }> } }
  const other = 'fake-b.safetensors' // the one that is not loaded: the loaded one is written as ''
  const make = async (name: string, body: object, how: object, axes: object) => {
    const answer = await request.post('/nyxdiffusion/recipes/save', { data: { name, note: '', request: { ...whole, cards: [], ...body }, finish: { ...finish, ...how }, axes } })
    expect(answer.ok()).toBe(true)
  }
  const regions = { across: true, ratios: [1, 2], prompts: ['a jug', 'a bell'], negatives: ['', ''], strength: 1 }
  const guide = { ref, type: 'depth', preprocessor: 'none', model: options.controls.types.depth.models[0], weight: 0.7, start: 0, end: 0.8, mode: 'balanced', resolution: 0 }
  await make('Before it', { model: other, prompt: 'two on a shelf', width: 640, height: 960, steps: 17, regions, controls: [guide] }, { scale: 1.75, denoise: 0.2, own: ['scale', 'denoise'] }, { x: { kind: 'cfg', values: '4, 5' }, y: { kind: 'steps', values: '10, 20' }, z: { kind: '', values: '' } })
  await make('After it', { model: '', prompt: 'something quite else', width: 512, height: 512, steps: 30, regions: undefined, controls: [] }, { scale: 1.25, denoise: 0.6, own: ['scale', 'denoise'] }, { x: { kind: 'text', values: 'a, b' }, y: { kind: '', values: '' }, z: { kind: '', values: '' } })
  await open(page)
  await expect(page.locator('aside').getByLabel('Prompt', { exact: true })).toHaveValue('a jug') // the form of before is back
  const use = async (name: string) => {
    await goTo(page, 'Recipes')
    await card(page, name).getByRole('button', { name: 'Use', exact: true }).click()
    await expect(current(page)).toHaveText('Generate')
    await expect(notice(page)).toContainText(`from the recipe “${name}”`)
  }
  await use('Before it')
  const before = await form()
  expect(before.whole).toMatchObject({ model: other, width: 640, prompt: 'two on a shelf', regions: { ratios: [1, 2] }, controls: [{ ref, weight: 0.7 }] })
  expect([before.finish.scale, before.axes]).toMatchObject([1.75, { x: { kind: 'cfg' }, y: { kind: 'steps' } }])

  await use('After it')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('aside').getByLabel('Prompt', { exact: true })).toHaveValue('two on a shelf')
  expect(await form()).toEqual(before)

  // What was changed by hand since stays as it is.
  await use('After it')
  await page.locator('aside').getByLabel('Prompt', { exact: true }).fill('mine by now')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  const mixed = await form()
  expect(mixed.whole).toMatchObject({ prompt: 'mine by now', width: 640, model: other, regions: { ratios: [1, 2] } })
})

test('[RECIPE-027] Undo after Use of a recipe with a LoRA takes that LoRA away again, and brings back the one of before', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  const words = page.locator('aside').getByLabel('Prompt', { exact: true })
  const chips = page.locator('aside').getByRole('region', { name: 'Styles and LoRAs' })
  const made = await request.post('/nyxdiffusion/recipes/save', { data: { name: 'With a LoRA', note: '', request: { prompt: 'a field at dusk, <lora:detail_slider:0.8>', negative: 'fog', model: '', steps: 21, width: 640, height: 640, cards: [] } } })
  expect(made.ok()).toBe(true)
  const use = async () => {
    await goTo(page, 'Recipes')
    await card(page, 'With a LoRA').getByRole('button', { name: 'Use', exact: true }).click()
    await expect(notice(page)).toContainText('from the recipe “With a LoRA”')
    await expect(words).toHaveValue(/a field at dusk, <lora:detail_slider:0\.8>/)
    await expect(chips).toContainText('detail_slider')
  }
  const undo = () => notice(page).getByRole('button', { name: 'Undo' }).click()

  await words.fill('a jug')
  await use()
  await undo()
  await expect(words).toHaveValue('a jug')
  await expect(chips.getByText('detail_slider')).toHaveCount(0)

  // A LoRA of one's own comes back, the one of the recipe goes.
  await words.fill('a jug, <lora:pony_look:0.5>')
  await words.blur()
  await expect(chips).toContainText('pony_look')
  const before = await words.inputValue()
  await use()
  await undo()
  await expect(words).toHaveValue(before)
  await expect(chips.getByText('detail_slider')).toHaveCount(0)
  await expect(chips).toContainText('pony_look')

  // What was typed since stays, the LoRA of the recipe goes all the same.
  await words.fill('a jug')
  await use()
  await words.press('Control+End')
  await words.pressSequentially(', a bell')
  await undo()
  await expect(words).toHaveValue('a jug, a bell')
  await expect(chips.getByText('detail_slider')).toHaveCount(0)
})

test('[LIB-044] pictures made while the library is open come into it; further down the list stays as it is', async ({ page, request }) => {
  for (let at = 0; at < 6; at++) await makeSheet(request, `before the kites ${at}`, 8)
  await open(page)
  await goTo(page, 'Library')
  const list = page.locator('[data-found]')
  await expect(list.first()).toBeVisible()
  const ends = async () => {
    await settled(request)
    return (await sheets(request))[0].pictures[0].id
  }
  // Asked for from this page, so that the page hears of its end, and the library opened before it.
  const make = async (words: string) => {
    await goTo(page, 'Generate')
    await page.locator('aside').getByLabel('Prompt', { exact: true }).fill(words)
    await page.locator('aside [aria-label="Batch count"]').fill('4')
    await page.locator('aside').getByRole('button', { name: /^(Generate|Add) ?/ }).last().click()
    await goTo(page, 'Library')
    await expect(list.first()).toBeVisible()
  }
  await make('a kite at the top')
  const first = await ends()
  await expect(page.locator(`[data-found="${first}"]`)).toBeVisible()
  expect(await list.evaluateAll((all) => new Set(all.map((one) => one.getAttribute('data-found'))).size === all.length)).toBe(true)

  await make('a kite further down')
  await list.first().evaluate((one) => {
    let box = one.parentElement!
    while (box.scrollHeight <= box.clientHeight + 10 || getComputedStyle(box).overflowY === 'visible') box = box.parentElement!
    box.scrollTop = 400
  })
  const top = () => page.locator(`[data-found="${first}"]`).evaluate((one) => Math.round(one.getBoundingClientRect().top))
  await page.waitForTimeout(200)
  const was = await top()
  await ends()
  await page.waitForTimeout(1500) // nothing is to happen: time for it to happen wrongly
  expect(await top()).toBe(was)
})

test('[LIB-045] with more batches than the page lists, a batch of one picture comes into the open library too', async ({ page, request }) => {
  for (let at = 0; at < 14; at++) await makeSheet(request, `one lantern ${at}`, 1)
  const kept = await sheets(request)
  // Of one each, so the number of pictures stays; a pinned batch of another test may stand after them.
  expect(kept.slice(0, 12).map((sheet) => sheet.pictures.length)).toEqual(Array(12).fill(1))
  let newest = kept[0].id
  await open(page)
  for (const words of ['a lantern lit', 'a second lantern lit']) {
    await goTo(page, 'Generate')
    await page.locator('aside').getByLabel('Prompt', { exact: true }).fill(words)
    await page.locator('aside [aria-label="Batch count"]').fill('1')
    // Variants of a picture go first, so that the library is open before it is made.
    expect((await request.post('/nyxdiffusion/fix/redraw', { data: { id: kept[0].pictures[0].id, prompt: 'a lantern', strength: 0.5, count: 8, seed: -1 } })).ok()).toBe(true)
    await page.locator('aside').getByRole('button', { name: /^(Generate|Add) ?/ }).last().click()
    await goTo(page, 'Library')
    await expect(page.locator('[data-found]').first()).toBeVisible()
    expect((await sheets(request))[0].id).toBe(newest) // not made yet
    await settled(request)
    newest = (await sheets(request))[0].id
    await expect(page.locator(`[data-found="${(await sheets(request))[0].pictures[0].id}"]`)).toBeVisible()
  }
})
