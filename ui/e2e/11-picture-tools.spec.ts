import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { chooseFolder, current, goTo, inApp, notice, open, results, settled, sheets } from './helpers'

// Redraw in Fix, Enlarge only and finishing a folder, tags from a picture (the fake
// host has no tagger), favourite cards and tokens on Compose.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const sentence = (page: Page) => page.getByRole('button', { name: /^Hires fix: / })
const words = (page: Page) => page.getByLabel('Prompt', { exact: true })

/** Generate one through the server and give back its picture's id. */
async function onePicture(page: Page, prompt: string) {
  const { request } = page
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt, count: 1, cards: [], refs: [] } } })
  expect(answer.ok()).toBe(true)
  await settled(request)
  return (await sheets(request))[0].pictures[0].id
}

test('Redraw: its own words, disabled when empty, what is sent, Keep', async ({ page, request }) => {
  const id = await onePicture(page, 'a lighthouse on a cliff')
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  await open(page)
  await expect(current(page)).toHaveText('Fix')

  // 1. The fifth tool, opened with the picture's own words.
  for (const tool of ['Anatomy', 'Text', 'Inpaint', 'Outpaint', 'img2img']) await expect(page.getByRole('button', { name: tool, exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: 'img2img', exact: true }).first().click()
  const field = page.getByLabel('What the picture should show')
  await expect(field).toHaveValue('a lighthouse on a cliff')
  const main = panel(page).getByRole('button', { name: /^img2img · \d+ variants?$/ })
  await expect(main).toHaveText('img2img · 1 variant')

  // 3. Empty words: disabled, with its line.
  await field.fill('')
  await expect(main).toBeDisabled()
  await expect(panel(page)).toContainText('Write what the picture should show.')
  await field.fill('a lighthouse on a cliff, night, moonlight')
  await expect(panel(page).getByText('Back to its own prompt')).toBeVisible()

  // 2. What is sent: the defaults of options.redraw and a new seed.
  const sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/redraw'))
  await main.click()
  expect((await sent).postDataJSON()).toEqual({ id, prompt: 'a lighthouse on a cliff, night, moonlight', strength: 0.5, count: 1, seed: -1 })
  await settled(request)
  const keep = page.locator('header').getByRole('button', { name: 'Keep', exact: true })
  await expect(keep).toBeEnabled()
  await keep.click()
  await expect(notice(page)).toContainText('Kept')
  // 15e follow-up 3: a redrawn picture is in the tray's Fixed group.
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  expect(tray.find((entry: { id: string }) => entry.id === id).last).toBe('fixed')
})

test('Redraw on a picture that drew cards: the words as drawn, its cards, and a typed token refused', async ({ page, request }) => {
  const id = await onePicture(page, 'a knight, {sg:light}')
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const drawn = tray.find((entry: { id: string }) => entry.id === id).params.prompt as string
  expect(drawn).not.toContain('{sg:')
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  await open(page)
  await page.getByRole('button', { name: 'img2img', exact: true }).first().click()
  const field = page.getByLabel('What the picture should show')
  await expect(field).toHaveValue(drawn)
  await expect(panel(page)).toContainText('Styles drawn for it: light → Torchlight.')
  await expect(panel(page)).not.toContainText('Starts as the picture’s own prompt.')

  const main = panel(page).getByRole('button', { name: /^img2img · \d+ variants?$/ })
  await field.fill(`${drawn}, {sg:mood}`)
  await expect(main).toBeDisabled()
  await expect(panel(page)).toContainText('img2img does not draw random styles: write the style’s text in place of {sg:mood}.')
  await expect(panel(page)).toContainText('img2img does not draw random styles.')
  // Back to its words: the words as drawn, never the token.
  await panel(page).getByText('Back to its own prompt').click()
  await expect(field).toHaveValue(drawn)
  await expect(main).toBeEnabled()
})

test('[UI-118] Enlarge only: greyed fields and the sentence, and still on after a reload with no finish; a change made right before a reload is kept', async ({ page }) => {
  await open(page)
  await results(page)
  await sentence(page).click()
  const dialog = page.getByRole('dialog')
  const toggle = dialog.locator('#finish-enlarge-only')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect(dialog).toContainText('Denoising strength, tiles and Keep the pose do nothing with Enlarge only.')
  await expect(sentence(page)).toHaveAccessibleName(/enlarge only/)
  await expect(sentence(page)).not.toHaveAccessibleName(/strength/)
  // 15e follow-up 1: kept half a second after the change, with no finish.
  const answered = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/finish/settings'))
  expect((await answered).request().postDataJSON().how.enlarge_only).toBe(true)
  await page.reload()
  await expect(sentence(page)).toHaveAccessibleName(/enlarge only/)
  // Off again for the files after this one.
  await sentence(page).click()
  await page.getByRole('dialog').locator('#finish-enlarge-only').click()
  await expect(sentence(page)).not.toHaveAccessibleName(/enlarge only/)
  // Loaded anew before the half second is over, it is kept too.
  await page.evaluate(() => window.location.reload())
  await expect(sentence(page)).toBeVisible()
  await expect(sentence(page)).not.toHaveAccessibleName(/enlarge only/)
})

test('Finishing a folder: a missing path, then a folder of two pictures and a text file', async ({ page, request }) => {
  // Two pictures made by NyxDiffusion and a text file, in a folder of the run.
  const folder = resolve('e2e', process.env.NYXD_E2E_PORT && process.env.NYXD_E2E_PORT !== '7871' ? `.run-${process.env.NYXD_E2E_PORT}` : '.run', 'folder')
  mkdirSync(folder, { recursive: true })
  const ids = [await onePicture(page, 'a red boat'), await onePicture(page, 'a green field')]
  for (const [index, id] of ids.entries()) writeFileSync(join(folder, `p${index}.png`), await (await request.get(`/nyxdiffusion/image/${id}/full`)).body())
  writeFileSync(join(folder, 'notes.webp'), 'not a picture')
  // The library is past what is kept by now (10-civitai): old sheets go as new ones come, so the
  // new sheet is told by its id, not by the count.
  const before = (await sheets(request)).map((sheet) => sheet.id)

  await open(page)
  await results(page)
  await sentence(page).click()
  await inApp(page)
  await page.getByRole('button', { name: 'Hires fix for a folder…' }).click()
  const popover = page.getByRole('dialog', { name: 'Hires fix for a folder' })
  const path = popover.getByRole('group', { name: 'Folder', exact: true })
  const go = popover.getByRole('button', { name: 'Hires fix the folder' })
  await expect(go).toBeDisabled()

  // 9. A path that is not there: the popover stays open with the refusal.
  await chooseFolder(page, path, join(folder, 'nowhere'))
  await go.click()
  await expect(popover).toContainText('There is no such folder.')

  // 7. The folder: one sheet of two, the text file named as skipped.
  await chooseFolder(page, path, folder)
  await go.click()
  await expect(notice(page)).toContainText('2 pictures added to Results as one batch.')
  await expect(notice(page)).toContainText('1 skipped: notes.webp.')
  await settled(request)
  const made = (await sheets(request)).filter((sheet) => !before.includes(sheet.id))
  expect(made.map((sheet) => sheet.pictures.length)).toEqual([2])
})

test('No tagger: no words target, the line under the words, the drop is read, then added as a sheet', async ({ page, request }) => {
  const id = (await sheets(request))[0].pictures[0].id
  const before = (await sheets(request)).map((sheet) => sheet.id)
  await open(page)
  await goTo(page, 'Generate')
  // As a file dragged in from the desktop: the page script is a string (no DOM types here).
  await page.evaluate(`(async () => {
    const blob = await (await fetch('/nyxdiffusion/image/${id}/full')).blob()
    const moved = new DataTransfer()
    moved.items.add(new File([blob], 'drop.png', { type: 'image/png' }))
    window.moved = moved
    window.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: moved }))
  })()`)
  await expect(page.getByText(/^No tagger on disk\. A picture dropped here is imported normally/)).toBeVisible()
  await expect(page.locator('[data-tag-target]')).toHaveCount(0)
  await page.evaluate(`(() => {
    const field = document.querySelector('textarea[placeholder^="Tags or a sentence"]')
    field.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.moved }))
  })()`)
  // A dropped picture is read first: nothing is added until a choice is made.
  const reading = page.getByRole('dialog', { name: 'File details' })
  await expect(reading.getByText(/^(A1111 family|NyxDiffusion)/).first()).toBeVisible()
  expect((await sheets(request)).filter((sheet) => !before.includes(sheet.id))).toHaveLength(0)
  await reading.getByRole('button', { name: 'Add it to the library' }).click()
  await expect(reading).toHaveCount(0)
  await expect.poll(async () => (await sheets(request)).filter((sheet) => !before.includes(sheet.id)).length).toBe(1)
})

test('Favourite cards: the star on hover, not chosen, kept, listed under Favourites', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const nav = page.getByRole('navigation', { name: 'Style packs' })
  await nav.getByRole('button', { name: /^All categories \d+$/ }).click()
  const tile = page.locator('main [data-cell]').filter({ has: page.getByRole('button', { name: 'Dragon', exact: true }) })
  await tile.hover()
  await tile.getByRole('button', { name: 'Mark as favourite' }).click()
  await expect(tile.getByRole('button', { name: 'Remove from favourites' })).toBeVisible()
  await expect(page.locator('main')).toContainText('· 0 chosen')

  await page.reload()
  await expect(current(page)).toHaveText('Generate')
  await nav.getByRole('button', { name: /^Favourites 1$/ }).click()
  await expect(page.locator('main [data-cell]')).toHaveCount(1)
  await expect(page.locator('main [data-cell]').first()).toContainText('Dragon')
})

test('Tokens: Random style per image puts {sg:light} in, the line, Undo, an unknown category', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const nav = page.getByRole('navigation', { name: 'Style packs' })
  await nav.getByRole('button', { name: /^All categories \d+$/ }).click()
  await words(page).fill('a knight')
  const chip = page.locator('main h3').filter({ hasText: /^Light/i }).getByRole('button', { name: /^(Random style per image|In the prompt)/ })
  await chip.click()
  await expect(words(page)).toHaveValue('a knight, {sg:light}')
  // Only what is not here is said under the prompt; what a wildcard draws is in its chip's tip.
  const lines = page.getByRole('list', { name: 'What the prompt asks for and is not here' })
  await expect(lines).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'random: Light', exact: true })).toHaveAttribute('title', /one of 1 style per picture, drawn anew for each/)
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(words(page)).toHaveValue('a knight')

  await words(page).fill('a knight, {sg:lightin}')
  await expect(lines).toContainText('No pack contains category lightin. Skipped.')

  // Variants and wildcard lists that are there say nothing; a missing list, where it goes.
  await words(page).fill('a {red|blue} knight with a __pets__, {2$$sword|shield|bow}')
  await expect(lines).toHaveCount(0)
  await words(page).fill('a {red|blue} knight with a __pets__, {2$$sword|shield|bow}, __birds__')
  await expect(lines.getByRole('listitem').first()).toContainText('No wildcard list birds. __birds__ stays as written. Put birds.txt into')
  await words(page).fill('a {sg:light} knight with a __pets__, {2$$sword|shield|bow}, {sg:light:Zzz}')
  await expect(lines.getByRole('listitem').first()).toHaveText('{sg:light:Zzz} No style in LIGHT matches. Skipped.')
  await expect(lines.getByRole('listitem')).toHaveCount(1)
  await words(page).fill('')

  // Booru tags offered while a tag is typed: the most used first, Enter or Tab takes one.
  await words(page).fill('1girl, ')
  await words(page).pressSequentially('red')
  const offered = page.getByRole('listbox', { name: 'Tags to put in' })
  // The tags, then a card its name starts.
  await expect(offered.getByRole('option')).toHaveText([/^red hair/, /^red eyes/, /^Red Coat\s*style/])
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(words(page)).toHaveValue('1girl, red eyes, ')
  await words(page).pressSequentially('smi')
  await page.keyboard.press('Tab')
  await expect(words(page)).toHaveValue('1girl, red eyes, smile \\(expression\\), ')
  // Frames held back, as on a busy machine: the caret is after the tag taken all the same, and
  // what is written next is not cut into.
  await page.evaluate('{ const usual = window.requestAnimationFrame; window.usualFrame = usual; window.requestAnimationFrame = (run) => setTimeout(() => usual(run), 400) }')
  await words(page).fill('1girl, red')
  await expect(offered.getByRole('option').first()).toHaveText(/^red hair/)
  await page.keyboard.press('Enter')
  await page.keyboard.type('x')
  await expect(words(page)).toHaveValue('1girl, red hair, x')
  await page.waitForTimeout(600)
  await page.keyboard.type('y')
  await expect(words(page)).toHaveValue('1girl, red hair, xy')
  // One taken in the middle leaves the caret there.
  await words(page).fill('red, a hat')
  await words(page).evaluate((element) => (element as unknown as { setSelectionRange(from: number, to: number): void }).setSelectionRange(3, 3))
  await page.keyboard.press('Control+Space')
  await expect(offered.getByRole('option').first()).toHaveText(/^red hair/)
  await page.keyboard.press('Enter')
  await expect(words(page)).toHaveValue('red hair, a hat')
  expect(await words(page).evaluate((element) => (element as unknown as { selectionStart: number }).selectionStart)).toBeLessThanOrEqual(10)
  await page.evaluate('window.requestAnimationFrame = window.usualFrame')
  // In sentences nothing is offered until Ctrl+Space asks.
  await words(page).fill('A woman walks through the rain with her umbrella. She has red')
  await expect(offered).toHaveCount(0)
  await page.keyboard.press('Control+Space')
  await expect(offered.getByRole('option').first()).toHaveText(/^red hair/)
  await page.keyboard.press('Enter')
  await expect(words(page)).toHaveValue('A woman walks through the rain with her umbrella. She has red hair')
  await words(page).fill('1girl, red')
  await expect(offered).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(offered).toHaveCount(0)
  await words(page).fill('')
})

test('[FIX-106] Hires fix of a folder takes every picture of it, in batches, and one that stopped goes on with the rest', async ({ page, request }) => {
  const folder = resolve('e2e', process.env.NYXD_E2E_PORT && process.env.NYXD_E2E_PORT !== '7871' ? `.run-${process.env.NYXD_E2E_PORT}` : '.run', 'large-folder')
  mkdirSync(folder, { recursive: true })
  // A plain square of 16 px.
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAI0lEQVR4nGPUiJrGQApgIkk1w6gG4gATkergYFQDMYDkUAIAix8BODKfyS8AAAAASUVORK5CYII=', 'base64')
  for (let n = 0; n < 67; n++) writeFileSync(join(folder, `p${String(n).padStart(3, '0')}.png`), bytes)
  const asked: string[] = []
  let refuse = true
  await page.route('**/finish/folder', async (route) => {
    const { after } = route.request().postDataJSON() as { after: string }
    asked.push(after)
    if (after && refuse) await route.fulfill({ status: 500, json: { error: 'The disk is full.' } })
    else await route.continue()
  })
  await open(page)
  await results(page)
  await sentence(page).click()
  await inApp(page)
  await page.getByRole('button', { name: 'Hires fix for a folder…' }).click()
  const popover = page.getByRole('dialog', { name: 'Hires fix for a folder' })
  await chooseFolder(page, popover.getByRole('group', { name: 'Folder', exact: true }), folder)
  const go = popover.getByRole('button', { name: 'Hires fix the folder' })
  await go.click()
  // Each picture is read, kept with a small one of it and its prompt: longer than a click on a busy computer.
  const taken = { timeout: 120_000 }
  await expect(popover).toContainText('64 pictures were taken, 3 are left. The disk is full. Press again to go on with the rest.', taken)
  refuse = false
  await go.click()
  await expect(notice(page)).toContainText('3 pictures added to Results as one batch.', taken)
  expect(asked).toEqual(['', 'p063.png', 'p063.png'])
  // Closed while it is taken: no more is asked for, and it is said how far it came.
  await page.getByRole('button', { name: 'Hires fix for a folder…' }).click()
  await go.click()
  await expect(popover.getByRole('button', { name: 'Reading…' })).toBeDisabled()
  await popover.getByRole('button', { name: 'Cancel' }).click()
  await expect(notice(page)).toContainText('64 pictures were taken, 3 are left. Press again to go on with the rest.', taken)
  expect(asked).toEqual(['', 'p063.png', 'p063.png', ''])
  // What they are made into is not looked at here.
  const { jobs } = (await (await request.get('/nyxdiffusion/jobs')).json()) as { jobs: { id: string; state: string }[] }
  for (const job of jobs.filter(({ state }) => state === 'waiting' || state === 'running').reverse()) await request.post('/nyxdiffusion/jobs/cancel', { data: { job: job.id } })
  await settled(request)
  await onePicture(page, 'a quay') // the newest batch is an ordinary one again
})
