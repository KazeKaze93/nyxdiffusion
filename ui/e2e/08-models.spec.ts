import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { choose, goTo, notice, open, settled, unfold, withTheModelInUse } from './helpers'

// The models shelf, LoRA chips, the model part of the form and the LoRA axis. The
// fake host is given a folder of header-only models by serve.mjs: checkpoints fake-a and fake-b
// (SDXL), LoRAs detail_slider (NoobAI), characters/knight_girl (Illustrious), styles/pony_look
// (Pony), styles/old_ink (SD 1.5), and the embedding soft_negative.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside:not([aria-label="The chosen model"])').first()
const packs = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const shelf = (page: Page) => page.locator('main')
const tile = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const preview = (page: Page) => panel(page).locator('p', { hasText: '<lora:' }).first()
const makeButton = (page: Page) => page.getByRole('button', { name: /^Generate / })
const settingsButton = (page: Page) => panel(page).getByRole('button', { name: /^Generation settings: / })

async function note(request: APIRequestContext, kind: string, file: string, changes: Record<string, unknown>) {
  const answer = await request.post('/nyxdiffusion/models/note', { data: { kind, file, ...changes } })
  expect(answer.ok()).toBe(true)
}

/** Compose, with no regions left from an earlier file. */
async function compose(page: Page) {
  await open(page)
  await goTo(page, 'Generate')
  const off = panel(page).getByRole('button', { name: 'Remove regions' })
  if (await off.count()) await off.click()
}

async function shelfOf(page: Page, kind: 'Checkpoints' | 'LoRAs' | 'Embeddings') {
  await packs(page).getByRole('button', { name: new RegExp(`^${kind}`) }).click()
  await expect(page.getByRole('searchbox').or(page.getByPlaceholder('Search models and tags'))).toBeVisible()
}

test('the shelf: three entries, folders, search by trigger words, favourites', async ({ page }) => {
  await compose(page)
  await expect(packs(page)).toContainText('Models')
  await expect(packs(page).getByRole('button', { name: /^Checkpoints/ })).toContainText('2')
  await expect(packs(page).getByRole('button', { name: /^LoRAs/ })).toContainText('4')
  await expect(packs(page).getByRole('button', { name: /^Embeddings/ })).toContainText('1')

  await shelfOf(page, 'LoRAs')
  await expect(shelf(page)).toContainText(/characters\s*1/)
  await expect(shelf(page)).toContainText(/styles\s*1/)
  // Old ink is SD 1.5, the loaded model SDXL: in the collapsed group.
  await expect(shelf(page)).toContainText('Do not fit this checkpoint (1)')
  await expect(tile(page, 'old_ink')).toHaveCount(0)

  await page.getByPlaceholder('Search models and tags').fill('silver armor')
  await expect(tile(page, 'knight_girl')).toBeVisible()
  await expect(tile(page, 'detail_slider')).toHaveCount(0)
  await page.getByPlaceholder('Search models and tags').fill('')

  await page.getByRole('button', { name: 'Star pony_look' }).click()
  await page.getByRole('button', { name: 'Favourites only', exact: true }).click()
  await expect(tile(page, 'pony_look')).toBeVisible()
  await expect(tile(page, 'detail_slider')).toHaveCount(0)
  // Remark 5: unstarred under Favourites, it leaves the list at once; Undo stars it again.
  await page.getByRole('button', { name: 'Remove pony_look from favourites' }).click()
  await expect(tile(page, 'pony_look')).toHaveCount(0)
  await expect(notice(page)).toContainText('pony_look is no longer a favourite.')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(tile(page, 'pony_look')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Remove pony_look from favourites' })).toBeVisible()
  await page.getByRole('button', { name: 'Remove pony_look from favourites' }).click()
  await expect(tile(page, 'pony_look')).toHaveCount(0)
  await page.getByRole('button', { name: 'Favourites only', exact: true }).click()
  await expect(tile(page, 'detail_slider')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Star pony_look' })).toBeVisible()

  // The detail column: the description as plain words, trigger words, weight.
  await tile(page, 'detail_slider').click()
  const detail = page.getByRole('complementary', { name: 'The chosen model' })
  await expect(detail).toContainText('More or less detail.')
  await expect(detail.getByRole('checkbox', { name: 'sharp focus' })).toBeVisible()
  await expect(detail).toContainText('0.60')
})

test('[MODEL-032] a star still on its way counts among the favourites asked for at once', async ({ page, request }) => {
  await compose(page)
  await shelfOf(page, 'LoRAs')
  await page.route('**/nyxdiffusion/models/note', async (route) => {
    await new Promise((later) => setTimeout(later, 800))
    await route.continue()
  })
  await page.getByRole('button', { name: 'Star pony_look' }).click()
  await page.getByRole('button', { name: 'Favourites only', exact: true }).click()
  await expect(tile(page, 'pony_look')).toBeVisible()
  await expect(tile(page, 'detail_slider')).toHaveCount(0)
  await note(request, 'loras', 'styles/pony_look.safetensors', { favourite: null })
})

test('criterion 3: with the line unset nothing is hidden; set to NoobAI, Pony goes to other bases', async ({ page, request }) => {
  await compose(page)
  await shelfOf(page, 'LoRAs')
  await expect(shelf(page)).toContainText('fake-a has no family set. Set it to hide LoRAs for other families.')
  await expect(tile(page, 'pony_look')).toBeVisible()
  await expect(tile(page, 'knight_girl')).toBeVisible()

  await note(request, 'checkpoints', 'fake-a.safetensors', { defaults: { line: 'NoobAI' } })
  await page.reload()
  await goTo(page, 'Generate')
  await shelfOf(page, 'LoRAs')
  await expect(shelf(page)).not.toContainText('has no line set')
  await expect(tile(page, 'knight_girl')).toBeVisible()
  await expect(tile(page, 'pony_look')).toHaveCount(0)
  await page.getByRole('button', { name: 'Another model family, results may vary (1)' }).click()
  await expect(tile(page, 'pony_look')).toBeVisible()
  await expect(tile(page, 'old_ink')).toHaveCount(0)
  await page.getByRole('button', { name: 'Do not fit this checkpoint (1)' }).click()
  await expect(tile(page, 'old_ink')).toBeVisible()
  // [MODEL-001] The three answers, each in its own words.
  for (const [name, fit] of [['knight_girl', 'family'], ['pony_look', 'architecture'], ['old_ink', 'no']]) {
    await tile(page, name).click()
    await expect(page.getByRole('complementary', { name: 'The chosen model' }).locator('[data-fit]')).toHaveAttribute('data-fit', fit)
  }

  // A chip of a LoRA for another line is red, not taken out.
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a knight, <lora:pony_look:1>')
  await panel(page).getByLabel('Prompt', { exact: true }).blur()
  const chip = panel(page).getByRole('button', { name: /^pony_look 1.00: its weight and trigger words/ })
  await expect(chip).toHaveAttribute('title', /^It is made for Pony, not for the checkpoint in use\. Same architecture/)
  await panel(page).getByRole('button', { name: 'Remove pony_look' }).click()

  await note(request, 'checkpoints', 'fake-a.safetensors', { defaults: null })
})

test('chips: put in from the shelf, typed tags, the popover, over the steps, a missing LoRA', async ({ page }) => {
  await compose(page)
  await shelfOf(page, 'LoRAs')
  await tile(page, 'detail_slider').click()
  await page.getByRole('button', { name: 'Use it' }).click()
  await expect(tile(page, 'detail_slider')).toContainText('in use')
  await expect(panel(page)).toContainText('Styles and LoRAs1')
  await unfold(page, 'Full prompt')
  await expect(preview(page)).toHaveText('<lora:detail_slider:0.6>, detailed')

  // The popover: 0.6 → 0.8 by keys, a second trigger word ticked.
  await panel(page).getByRole('button', { name: /^detail_slider 0\.60: its weight and trigger words/ }).click()
  const popover = page.getByRole('dialog', { name: 'detail_slider: its weight and trigger words' })
  await popover.getByRole('slider').focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await popover.getByRole('checkbox', { name: 'sharp focus' }).click()
  await expect(preview(page)).toHaveText('<lora:detail_slider:0.8>, detailed, sharp focus')
  await page.keyboard.press('Escape')

  // A typed tag becomes a chip, its trigger word that follows it ticked.
  const words = panel(page).getByLabel('Prompt', { exact: true })
  const kept = '<lora:detail_slider:0.8>, detailed, sharp focus'
  await expect(words).toHaveValue(kept)
  await words.fill(`${kept}, a girl in a field, <lora:knight_girl:0.7>, knight girl`)
  await words.blur()
  await expect(words).toHaveValue(`${kept}, a girl in a field, <lora:knight_girl:0.7>, knight girl`)
  await expect(panel(page).getByRole('button', { name: /^knight_girl 0\.70: its weight and trigger words/ })).toBeVisible()
  await expect(preview(page)).toContainText('<lora:knight_girl:0.7>, knight girl')

  // A tag under the LoRA's alias (as the host's own LoRA cards write it): the chip of its file.
  await words.fill(`${kept}, a girl in a field, <lora:training_0042:0.5>`)
  await words.blur()
  const aliased = panel(page).getByRole('button', { name: /^knight_girl 0\.50: its weight and trigger words/ })
  await expect(aliased).toBeVisible()
  await expect(aliased).toHaveAttribute('title', /^Weight and trigger words/)
  await expect(panel(page).getByRole('button', { name: /^training_0042/ })).toHaveCount(0)
  await expect(preview(page)).toContainText(', knight girl')
  await words.fill(`${kept}, a girl in a field, <lora:knight_girl:0.7>, knight girl`)
  await words.blur()

  // Over the steps: a bad schedule stops the sheet with the server's sentence.
  const both = `${kept}, a girl in a field, <lora:knight_girl:0.7>, knight girl`
  await words.fill(`${both}, <lora:pony_look:0@0,x>`)
  await words.blur()
  await expect(panel(page).getByRole('button', { name: /^pony_look over the steps/ })).toBeVisible()
  await expect(makeButton(page)).toBeDisabled()
  await expect(panel(page)).toContainText("Write LoRA weight changes as WEIGHT@WHEN")
  // Written right, the same chip changes and the sheet can be made; its tag goes as written.
  await words.fill(`${both}, <lora:pony_look:0@0,1@0.5>`)
  await words.blur()
  await expect(makeButton(page)).toBeEnabled()
  await expect(preview(page)).toContainText('<lora:pony_look:0@0,1@0.5>')
  await panel(page).getByRole('button', { name: 'Remove pony_look' }).click()
  await expect(makeButton(page)).toBeEnabled()

  // A LoRA the host does not have: red, with why.
  await words.fill(`${both}, <lora:nothing_here:1>`)
  await words.blur()
  await expect(panel(page).getByRole('button', { name: /^nothing_here 1.00: its weight and trigger words/ })).toHaveAttribute('title', /^Not in the engine's LoRA folders\./)
  await panel(page).getByRole('button', { name: 'Remove nothing_here' }).click()

  // The sheet carries the chips as tags in the words.
  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  await makeButton(page).click()
  const body = (await sent).postDataJSON() as { request: { prompt: string; loras?: unknown } }
  expect(body.request.prompt).toContain('<lora:detail_slider:0.8>, detailed, sharp focus')
  expect(body.request.prompt).toContain('<lora:knight_girl:0.7>, knight girl')
  expect(body.request.loras).toBeUndefined()
  await settled(page.request)
})

test('the model part: its own settings with Undo, going on with a second model, mixing one in', async ({ page, request }) => {
  await withTheModelInUse(request)
  await note(request, 'checkpoints', 'fake-b.safetensors', { defaults: { steps: 30, cfg: 6 } })
  await compose(page)
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a lighthouse at dusk')
  await settingsButton(page).click()
  const model = page.getByRole('region', { name: 'Generation settings' }).getByRole('combobox', { name: 'Model', exact: true })
  const steps = page.getByLabel('Steps', { exact: true })
  await expect(steps).toHaveValue('25')

  await choose(page, model, 'fake-b.safetensors')
  await expect(notice(page)).toContainText('fake-b’s own settings taken')
  await expect(steps).toHaveValue('30')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  // The click on the notice closed the settings.
  if (!(await steps.count())) await settingsButton(page).click()
  await expect(steps).toHaveValue('25')
  await expect(model).toHaveText(/^Loaded now:/)

  // Go on with fake-b from 50%: in the sentence and in the request; regions wait for None.
  const second = page.getByRole('group', { name: 'A second model' })
  await second.getByRole('button', { name: 'Go on with' }).click()
  await expect(page.getByRole('combobox', { name: 'The second model' })).toHaveText('fake-b.safetensors')
  await page.keyboard.press('Escape')
  await expect(settingsButton(page)).toContainText('then fake-b from 50%')
  await expect(panel(page).getByRole('button', { name: 'Open Regional Prompter' })).toBeDisabled()
  await expect(panel(page)).toContainText('Not while continuing with a second model. Set it to None first.')
  let sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  await makeButton(page).click()
  let body = (await sent).postDataJSON() as { request: { switch?: unknown; mix?: unknown } }
  expect(body.request.switch).toEqual({ model: 'fake-b.safetensors', at: 0.5 })
  expect(body.request.mix).toBeUndefined()
  await settled(request)
  // The sheet went to Pick; its bar says the second model too.
  await expect(page.getByText(/then fake-b from 50%/).first()).toBeVisible()
  await goTo(page, 'Generate')

  // Mix in at 95%.
  await settingsButton(page).click()
  await second.getByRole('button', { name: 'Mix in' }).click()
  await page.getByText('Its share', { exact: true }).locator('xpath=ancestor::*[.//*[@role="slider"]][1]').getByRole('slider').focus()
  await page.keyboard.press('End')
  await page.keyboard.press('Escape')
  await expect(settingsButton(page)).toContainText('mixed with fake-b at 95%')
  sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  await makeButton(page).click()
  body = (await sent).postDataJSON() as { request: { switch?: unknown; mix?: unknown } }
  expect(body.request.mix).toEqual({ model: 'fake-b.safetensors', ratio: 0.95 })
  expect(body.request.switch).toBeUndefined()
  await settled(request)
  await goTo(page, 'Generate')

  await settingsButton(page).click()
  await second.getByRole('button', { name: 'None' }).click()
  await page.keyboard.press('Escape')
  await note(request, 'checkpoints', 'fake-b.safetensors', { defaults: null })
})

test('the LoRA axis: which LoRA, its weights, and the request it sends', async ({ page }) => {
  await compose(page)
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a lighthouse at dusk')
  await goTo(page, 'X/Y/Z plot')
  await choose(page, page.getByRole('combobox', { name: 'X axis' }), 'LoRA weight')
  await expect(page.locator('aside').getByRole('button', { name: 'Generate pictures', exact: true })).toBeDisabled()
  await expect(page.getByText('Choose which LoRA’s weight changes.')).toBeVisible()
  await page.getByLabel('Which LoRA').first().fill('detail_slider')
  await expect(page.getByText('Not in the prompt: it is added at the end, at each weight.')).toBeVisible()
  await page.getByLabel('X axis: add a value').fill('0, 0.5, 1')
  await page.getByLabel('X axis: add a value').press('Enter')
  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/matrix') && asking.method() === 'POST')
  await page.getByRole('button', { name: 'Generate 3 pictures' }).click()
  const body = (await sent).postDataJSON() as { x: unknown }
  expect(body.x).toEqual({ kind: 'lora', lora: 'detail_slider', values: '0\n0.5\n1' })
  await settled(page.request)
  // The sheet's heading names the LoRA, its columns the weights.
  const sheet = page.locator('main')
  await expect(sheet.getByText('LoRA detail_slider', { exact: true }).first()).toBeVisible()
  for (const band of ['0', '0.5', '1']) await expect(sheet.getByText(band, { exact: true }).first()).toBeVisible()
})

test('the page’s own lists: the shelf sorted, a checkpoint’s line chosen and set back to none', async ({ page, request }) => {
  await note(request, 'checkpoints', 'fake-b.safetensors', { defaults: null })
  await compose(page)
  await shelfOf(page, 'Checkpoints')
  // The browser's own select is never used.
  await expect(page.locator('select')).toHaveCount(0)
  const sort = page.getByRole('combobox', { name: 'Sort' })
  await expect(sort).toHaveText('By folder')
  await choose(page, sort, 'Newest files')
  await expect(sort).toHaveText('Newest files')
  await choose(page, sort, 'By folder')
  await expect(sort).toHaveText('By folder')

  await tile(page, 'fake-b').click()
  const line = page.getByRole('combobox', { name: 'Model family of fake-b' })
  await expect(line).toHaveText(/^(Not set|From its files)/)
  await choose(page, line, 'Pony')
  await expect(line).toHaveText('Pony')
  await expect(notice(page)).toContainText('fake-b is in the Pony family.')
  await choose(page, line, /^(Not set|From its files)/)
  await expect(notice(page)).toContainText('fake-b has no family set.')
  await expect(line).toHaveText(/^(Not set|From its files)/)
})

test('the family of a checkpoint: known ones, plain SDXL, or a name of one’s own', async ({ page }) => {
  await compose(page)
  await shelfOf(page, 'Checkpoints')
  await tile(page, 'fake-b').click()
  const family = page.getByRole('combobox', { name: 'Model family of fake-b' })
  await choose(page, family, 'Plain SDXL')
  await expect(family).toHaveText('Plain SDXL')
  // Escape leaves what was; Enter keeps the name written.
  await choose(page, family, 'Another…')
  const writing = page.getByRole('textbox', { name: 'Model family of fake-b' })
  await writing.fill('Nowhere')
  await writing.press('Escape')
  await expect(family).toHaveText('Plain SDXL')
  await choose(page, family, 'Another…')
  await writing.fill('  Harbour XL ')
  await writing.press('Enter')
  await expect(notice(page)).toContainText('fake-b is in the Harbour XL family.')
  await expect(family).toHaveText('Harbour XL')
  await page.reload()
  await goTo(page, 'Generate')
  await shelfOf(page, 'Checkpoints')
  await tile(page, 'fake-b').click()
  await expect(family).toHaveText('Harbour XL')
  await choose(page, family, /^(Not set|From its files)/)
  await expect(notice(page)).toContainText('fake-b has no family set.')
})

test('a checkpoint of sounds or 3D is not among those that make pictures, but folded away under them', async ({ page }) => {
  await page.route('**/nyxdiffusion/models?**', async (route) => {
    const answer = await (await route.fetch()).json()
    const first = answer.models[0]
    if (first?.kind === 'checkpoints') for (const [name, base] of [['a_song', 'Audio'], ['a_mesh', '3D'], ['a_video', 'Video'], ['a_mystery', '']]) answer.models.push({ ...first, name, file: `${name}.safetensors`, base })
    await route.fulfill({ json: answer })
  })
  await compose(page)
  // One of a base not told stays: it may well be one of pictures.
  await expect(packs(page).getByRole('button', { name: /^Checkpoints/ })).toContainText('6')
  await shelfOf(page, 'Checkpoints')
  await expect(tile(page, 'a_mystery')).toBeVisible()
  await expect(shelf(page)).toContainText(/6 checkpoints/)
  await expect(shelf(page).getByRole('button', { name: 'For video, sound and 3D (3)' })).toHaveAttribute('aria-expanded', 'false')
  for (const name of ['a_song', 'a_mesh', 'a_video']) await expect(tile(page, name)).toHaveCount(0)
})
