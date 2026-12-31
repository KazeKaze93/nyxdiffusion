import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, makeSheet, notice, open, settled } from './helpers'

const panel = (page: Page) => page.locator('aside').last()
const prompt = (page: Page) => panel(page).getByLabel('Prompt', { exact: true })
const main = (page: Page) => page.locator('main')
const kept = (page: Page) => page.evaluate("JSON.parse(localStorage.getItem('nyxdiffusion.session') || 'null')") as Promise<Record<string, unknown> | null>
const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=',
  'base64',
)
/** The reference picture, by the name it goes under: added again, it keeps its first one. */
const reference = async (request: APIRequestContext) => {
  const answer = await request.post('/nyxdiffusion/references/add?name=pose.png', { data: PICTURE })
  return ((await answer.json()) as { card: { name: string } }).card.name
}
/** The picker on its reference pictures: it opens on the tray when the tests before left pictures there. */
const fromReferences = (page: Page) => main(page).getByRole('radiogroup', { name: 'Pictures from' }).getByRole('radio', { name: 'Reference images' }).click()
/** The options as the server gives them, changed. */
const withOptions = (page: Page, change: (options: Record<string, never>) => void) =>
  page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    change(body)
    await route.fulfill({ response: answer, json: body })
  })
const generated = async (page: Page, words: string) => {
  await prompt(page).fill(words)
  await panel(page).getByRole('button', { name: /^Generate \d/ }).click()
  await expect(main(page).locator('[data-tile]').first()).toBeVisible({ timeout: 30_000 })
}

test('[GEN-006] what the last batch had and the form no longer has does not come back on a start', async ({ page }) => {
  await withOptions(page, (options) => {
    Object.assign(options['settings'], { regions: { layout: 'columns', prompts: ['a', 'b'], negatives: ['', ''], ratios: [1, 1] }, shift: 5, prediction: 'v', sampling: { freeu: true }, seamless: true, transparent: true, switch: { model: 'x', at: 0.5 } })
  })
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('a pier')
  await expect.poll(async () => (await kept(page))?.prompt).toBe('a pier')
  await page.reload()
  await goTo(page, 'Generate')
  await expect(prompt(page)).toHaveValue('a pier')
  await prompt(page).fill('a pier at noon')
  await expect.poll(async () => (await kept(page))?.prompt).toBe('a pier at noon')
  const form = (await kept(page))!
  for (const key of ['regions', 'shift', 'prediction', 'sampling', 'seamless', 'transparent', 'switch']) expect(form[key], key).toBeUndefined()
  // Nor with the last session not restored.
  await page.evaluate("localStorage.setItem('nyxdiffusion.restoreSession', '0')")
  await page.reload()
  await goTo(page, 'Generate')
  await prompt(page).fill('a lamp')
  await expect(panel(page).getByRole('button', { name: /^Generate \d/ })).not.toHaveAttribute('aria-disabled', 'true')
})

test('[GEN-012] without the last session a start has no results either; the pictures are kept', async ({ browser, page, request }) => {
  await makeSheet(request, 'a kite over the sea', 1)
  await open(page)
  await goTo(page, 'Generate')
  await page.locator('[data-middle] [role=radio]').last().click()
  await expect(main(page).locator('[data-tile]').first()).toBeVisible()
  const before = await (await request.get('/nyxdiffusion/library')).json()

  // A new window with the switch off, as the program opens: no pictures, no words of the last one.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [{ origin: new URL(page.url()).origin, localStorage: [{ name: 'nyxdiffusion.restoreSession', value: '0' }, { name: 'nyxdiffusion.middle', value: 'results' }] }] } })
  const next = await context.newPage()
  await open(next)
  await goTo(next, 'Generate')
  await expect(prompt(next)).toHaveValue('')
  await expect(main(next).locator('[data-tile]')).toHaveCount(0)
  await expect(next.locator('[data-middle] [role=radio]').first()).toHaveAttribute('aria-checked', 'true')
  await expect(panel(next)).not.toContainText('a kite over the sea')
  await next.locator('[data-middle] [role=radio]').last().click()
  await expect(main(next).getByText('Results are cleared')).toBeVisible()
  expect((await (await request.get('/nyxdiffusion/library')).json()).sheets.length).toBe(before.sheets.length)

  // What is made in this window stays when its page is loaded anew (the engine started again).
  await prompt(next).fill('a lantern')
  await panel(next).getByRole('button', { name: /^Generate \d/ }).click()
  await expect(main(next).locator('[data-tile]').first()).toBeVisible({ timeout: 30_000 })
  await settled(request)
  const made = await main(next).locator('[data-tile]').count()
  await next.reload()
  await expect(main(next).locator('[data-tile]')).toHaveCount(made)
  // The empty form beside it: whose words the folded line shows is said.
  await expect(panel(next)).toContainText('Last picture: a lantern')
  await main(next).getByRole('button', { name: /^Batch history/ }).click()
  await next.getByRole('button', { name: /^Show the \d+ cleared/ }).click()
  await expect(main(next).locator('[data-tile]').nth(made)).toBeVisible()
  await context.close()
})

test('[CN-007] the picture of a ControlNet deleted and another added: its settings open, not the results', async ({ page, request }) => {
  const name = await reference(request)
  await open(page)
  await goTo(page, 'Generate')
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  await fromReferences(page)
  await main(page).getByRole('button', { name: new RegExp(`^${name}\\b`) }).first().click()
  await expect(main(page).getByText('ControlNet 1 ·')).toBeVisible()
  await main(page).getByRole('button', { name: 'Replace the picture' }).click()
  await fromReferences(page)
  await main(page).getByRole('button', { name: `Delete ${name}`, exact: true }).click()
  await main(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(panel(page).getByRole('button', { name: /^Open ControlNet 1/ })).toHaveCount(0)
  await main(page).locator('input[type=file]').first().setInputFiles({ name: 'second pose.png', mimeType: 'image/png', buffer: PICTURE })
  await expect(main(page).getByText('ControlNet 1 ·')).toBeVisible()
  await expect(panel(page).getByRole('button', { name: /^Open ControlNet 1/ }).first()).toBeVisible()
})

test('[CN-008] a ControlNet model for another base is said, and stops Generate with the reason', async ({ page, request }) => {
  const name = await reference(request)
  await page.route('**/nyxdiffusion/models/checkpoints*', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    for (const entry of body.models) entry.base = 'SDXL'
    await route.fulfill({ response: answer, json: body })
  })
  await withOptions(page, (options) => Object.assign(options['controls'], { bases: { 'fake-depth': 'SD 1.5', 'fake-union': 'SDXL' } }))
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('a dancer')
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  await fromReferences(page)
  await main(page).getByRole('button', { name: new RegExp(`^${name}`) }).first().click()
  await main(page).getByRole('combobox').first().click()
  await page.getByRole('option', { name: 'Depth' }).click()
  // Of its two models the one that goes with the checkpoint is taken by itself.
  const model = main(page).getByRole('combobox').filter({ hasText: 'fake-' }).last()
  await expect(model).toContainText('fake-union')
  await model.click()
  await page.getByRole('option', { name: 'fake-depth · for SD 1.5' }).click()
  await expect(main(page).getByText('This model is for SD 1.5, the checkpoint is SDXL.')).toBeVisible()
  await expect(panel(page).locator('#why-not')).toContainText('its model is for SD 1.5')
})

test('[CN-009] a picture made with ControlNet says so on its tile and in How it was made', async ({ page, request }) => {
  const name = await reference(request)
  await open(page)
  await goTo(page, 'Generate')
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  await fromReferences(page)
  await main(page).getByRole('button', { name: new RegExp(`^${name}`) }).first().click()
  await generated(page, 'a dancer on a roof')
  const tile = main(page).locator('.tile-box').first()
  await expect(tile.locator('[data-control]')).toContainText('ControlNet: ')
  await tile.locator('[data-tile]').dblclick()
  await page.getByRole('dialog', { name: 'Picture, large' }).getByRole('button', { name: 'How it was made' }).click()
  await expect(page.getByRole('dialog', { name: 'How it was made' })).toContainText('weight 1.00')
})

test('[UI-017] V opens a picture and closes it, Esc closes it too', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await generated(page, 'a boat')
  const viewer = page.getByRole('dialog', { name: 'Picture, large' })
  await main(page).locator('[data-tile]').first().focus()
  await page.keyboard.press('v')
  await expect(viewer).toBeVisible()
  await page.keyboard.press('v')
  await expect(viewer).toHaveCount(0)
  await main(page).locator('[data-tile]').first().hover()
  await page.keyboard.press('v')
  await expect(viewer).toBeVisible()
  // With a panel over the picture V still closes it all; Esc closes the panel first.
  await viewer.getByRole('button', { name: 'How it was made' }).click()
  await page.keyboard.press('Escape')
  await expect(viewer).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
})

test('[UI-018] Cancel stands beside Generate on every middle, and nothing in the bar moves when a job runs', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await generated(page, 'a mill')
  const clear = main(page).getByRole('button', { name: 'Clear results' })
  await expect(panel(page).getByRole('button', { name: 'Cancel' })).toHaveCount(0, { timeout: 30_000 })
  const before = await clear.boundingBox()
  await page.route('**/nyxdiffusion/jobs*', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    const job = { id: 'still-going', kind: 'finish', state: 'running', total: 4, done: 1, progress: 0.3, pictures: [], sheet: '', label: '' }
    await route.fulfill({ response: answer, json: { ...body, jobs: [...body.jobs, job] } })
  })
  await page.reload()
  await goTo(page, 'Generate')
  await main(page).getByRole('radio', { name: /^Results/ }).click()
  await expect(panel(page).getByRole('button', { name: 'Cancel' })).toBeVisible()
  await expect(main(page).getByRole('button', { name: 'Cancel' })).toHaveCount(0)
  expect(await clear.boundingBox()).toEqual(before)
  await main(page).getByRole('radio', { name: 'Styles' }).click()
  await expect(panel(page).getByRole('button', { name: 'Cancel' })).toBeVisible()
})

test('[UI-019] cleared results say so and come back by one button', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await generated(page, 'a well')
  await expect(panel(page).getByRole('button', { name: 'Cancel' })).toHaveCount(0, { timeout: 30_000 })
  await main(page).getByRole('button', { name: 'Clear results' }).click()
  await expect(main(page)).toContainText('Results are cleared')
  await main(page).getByRole('button', { name: /^Show the \d+ cleared/ }).click()
  await expect(main(page).locator('[data-tile]').first()).toBeVisible()
})

test('[UI-020] the drafts the next batch deletes are shown, and kept by one button', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await panel(page).getByRole('spinbutton', { name: 'Batch count' }).fill('2')
  await generated(page, 'a gate')
  await expect(panel(page).getByRole('button', { name: 'Cancel' })).toHaveCount(0, { timeout: 30_000 })
  // As if the history were full.
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    await route.fulfill({ response: answer, json: { ...body, sheets: body.sheets.slice(0, 1), keep: 1 } })
  })
  await page.reload()
  await goTo(page, 'Generate')
  await main(page).getByRole('radio', { name: /^Results/ }).click()
  await main(page).getByRole('button', { name: /^Batch history/ }).click()
  const box = page.getByRole('dialog', { name: 'Batch history' })
  const thumbs = box.locator('[data-leaving] img')
  await expect(thumbs).toHaveCount(2)
  // One picked on its tile leaves the list, the other stays in it.
  await page.keyboard.press('Escape')
  await main(page).locator('[data-tile]').first().click()
  await main(page).getByRole('button', { name: /^Batch history/ }).click()
  await expect(thumbs).toHaveCount(1)
  await box.getByRole('button', { name: 'Keep them' }).click()
  await expect(box.locator('[data-leaving]')).toHaveCount(0)
})

test('[UI-021] every hidden field in force is named, and one press puts all back', async ({ page }) => {
  const HIDDEN = ['seed', 'scheduler', 'clipSkip', 'batch', 'seamless']
  await withOptions(page, (options) => {
    Object.assign(options, { setup: { kind: 'nyxdiffusion setup', version: 1, name: '', note: '', known: [], places: { request: { order: [], hidden: HIDDEN } } } })
  })
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('a hill')
  await expect.poll(async () => (await kept(page))?.prompt).toBe('a hill')
  await page.goto('about:blank')
  await page.addInitScript(() => {
    if (sessionStorage.getItem('put')) return
    const form = JSON.parse(localStorage.getItem('nyxdiffusion.session') ?? 'null')
    if (!form) return
    sessionStorage.setItem('put', '1')
    localStorage.setItem('nyxdiffusion.session', JSON.stringify({ ...form, seed: 77, clipSkip: 2, seamless: true }))
  })
  await open(page)
  await goTo(page, 'Generate')
  const mark = panel(page).getByRole('button', { name: '3 hidden settings in use' })
  await expect(mark).toHaveText('Hidden, in use: Seamless tile, Seed, Clip skip')
  await panel(page).getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(mark).toHaveCount(0)
  await expect.poll(async () => (await kept(page))?.seed).toBe(-1)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(mark).toBeVisible()
})

test('[UI-022] over an editor the tab says Styles and leads to them, whatever was open before', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^Reference images/ }).first().click()
  await panel(page).getByRole('button', { name: /Regional Prompter/ }).first().click()
  const tabs = main(page).getByRole('radiogroup', { name: 'What the middle shows' })
  await expect(tabs).toContainText('Styles')
  await expect(tabs).not.toContainText('Reference images')
})

test('[UI-023] in the smallest window the settings of a ControlNet stand under its pictures, not over them', async ({ page, request }) => {
  await page.setViewportSize({ width: 1000, height: 700 })
  const name = await reference(request)
  await open(page)
  await goTo(page, 'Generate')
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  await fromReferences(page)
  await main(page).getByRole('button', { name: new RegExp(`^${name}`) }).first().click()
  const mask = await main(page).getByRole('button', { name: 'Choose a mask' }).boundingBox()
  const type = await main(page).getByText('Control type').boundingBox()
  expect(type!.y).toBeGreaterThanOrEqual(mask!.y + mask!.height)
})
