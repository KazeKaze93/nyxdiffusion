import { expect, test } from '@playwright/test'

import { clearTray, current, goTo, makeSheet, notice, onResults, open, results, settled, sheets, station, unfold } from './helpers'

// The smoke checklist (docs: "NyxDiffusion — смоук и e2e", section 3), from an empty library:
// one path through every station, as a person new to NyxDiffusion would take it.
test.describe.configure({ mode: 'serial' })
// Run after other files it has what they left: their tray, and the count of the last batch in the form.
test.beforeAll(async ({ request }) => {
  await clearTray(request)
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  if ((settings.count ?? 1) !== 1) await makeSheet(request, 'one picture', 1)
})

test('an empty library opens on Compose', async ({ page }) => {
  await open(page)
  await expect(current(page)).toHaveText('Generate')
  await expect(page.locator('footer')).toContainText('Tray0')
  // One picture unless asked for more.
  await expect(page.locator('aside [aria-label="Batch count"]')).toHaveValue('1')
})

test('a request is put together from cards, cleared and brought back', async ({ page }) => {
  await open(page)
  const panel = page.locator('aside')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^All categories \d+$/ }).click()
  for (const name of ['Knight', 'Dragon', 'Meadow']) await page.locator('main').getByRole('button', { name, exact: true }).click()
  await expect(panel.locator('[data-chip]')).toHaveText([/^Knight/, /^Dragon/, /^Meadow/])
  // One's own words, before those of the styles.
  await panel.getByLabel('Prompt', { exact: true }).press('Control+Home')
  await page.keyboard.type('on a hill, wind, ')
  const whole = await panel.getByLabel('Prompt', { exact: true }).inputValue()
  expect(whole).toMatch(/^on a hill, wind, 1girl, knight, /)
  await unfold(page, 'Full prompt')
  await panel.getByLabel('Negative prompt', { exact: true }).fill('blurry')
  await expect(panel.getByText('Full prompt').locator('../..')).toContainText('knight')

  await page.getByRole('button', { name: 'Clear the prompt' }).click()
  await expect(panel.locator('[data-chip]')).toHaveCount(0)
  await expect(panel.getByLabel('Prompt', { exact: true })).toHaveValue('')
  await expect(panel.getByLabel('Negative prompt', { exact: true })).toHaveValue('blurry')
  await expect(notice(page)).toContainText('The prompt is cleared.')
  await expect(page.getByRole('button', { name: 'Clear the prompt' })).toBeDisabled()

  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(panel.locator('[data-chip]')).toHaveText([/^Knight/, /^Dragon/, /^Meadow/])
  await expect(panel.getByLabel('Prompt', { exact: true })).toHaveValue(whole)
})

test('a sheet is made, picked from, and finished', async ({ page, request }) => {
  await open(page)
  // Each test opens the page anew, and the page starts with an empty request.
  await page.locator('aside').getByLabel('Prompt', { exact: true }).fill('a knight on a hill')
  await page.locator('aside').getByLabel('Negative prompt', { exact: true }).fill('blurry')
  await page.locator('aside [aria-label="Batch count"]').fill('4')
  await page.getByRole('button', { name: /^Generate 4$/ }).click()
  await onResults(page)
  // This batch alone: other files leave theirs below it.
  const batch = page.locator('main section').filter({ hasText: 'a knight on a hill' }).first()
  const tiles = batch.getByRole('button', { name: /: press to pick$/ })
  await expect(tiles).toHaveCount(4, { timeout: 20_000 })
  await settled(request)

  // Pick two: they go to the tray.
  await tiles.nth(0).click()
  await tiles.nth(0).click() // the first one picked is no longer "press to pick": this is the next
  await expect(page.locator('footer')).toContainText('Tray2')
  await expect(page.locator('footer').getByRole('group', { name: 'draft' }).getByRole('button')).toHaveCount(2)

  // The keys act on the picture that has the focus: the arrow goes on to the next one, X rejects it.
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('x')
  await expect.poll(async () => (await sheets(request))[0].pictures.map((picture) => picture.rejected)).toEqual([false, false, true, false])
  await expect(page.locator('footer')).toContainText('Tray2')

  // A double click opens it large; Esc closes.
  await batch.locator('[data-tile]').last().dblclick()
  await expect(page.getByRole('dialog', { name: 'Picture, large' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Picture, large' })).toHaveCount(0)

  // Finish both: they leave the tray, and their tiles show the finished pictures.
  await page.getByRole('button', { name: /^Hires fix 2$/ }).click()
  await expect(batch.locator('[data-made="finished"]')).toHaveCount(2, { timeout: 30_000 })
  await expect(page.locator('footer')).toContainText('Tray2')
})

test('a picture in work goes to Fix and to Letter from its panel', async ({ page }) => {
  await open(page)
  await results(page)
  // The first is in the tray after its Hires fix: a click takes it out, and the other's thumbnail is the first one then.
  await page.locator('[data-tile]').first().click()
  await expect(page.locator('footer')).toContainText('Tray1')
  const thumb = page.locator('footer').getByRole('button', { name: /^Seed \d+, hires fix$/ }).first()
  await thumb.hover()
  for (const name of ['Fix', 'Letter', 'Remove from tray']) await expect(page.getByRole('button', { name, exact: true }).last()).toBeVisible()

  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Fix', exact: true }).click()
  await expect(current(page)).toHaveText('Fix')
  await expect(page.locator('header').getByRole('button', { name: 'Keep', exact: true })).toBeVisible()
  await page.locator('header').getByRole('button', { name: 'Close', exact: true }).click()
  await onResults(page)

  await thumb.hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Letter', exact: true }).click()
  await expect(current(page)).toHaveText('Letter')
  await page.locator('header').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(current(page)).not.toHaveText('Letter')
})

test('X/Y/Z plot, Recipes and Statistics open', async ({ page }) => {
  await open(page)
  await goTo(page, 'X/Y/Z plot')
  await expect(page.getByRole('combobox', { name: 'X axis' })).toBeVisible()
  await expect(page.locator('aside').getByRole('button', { name: 'Generate pictures', exact: true })).toBeVisible()
  await goTo(page, 'Recipes')
  await expect(page.getByRole('button', { name: 'Save as a recipe' })).toBeVisible()
  await goTo(page, 'Statistics')
  await page.getByRole('button', { name: 'On disk' }).click()
  await expect(page.getByRole('heading', { name: 'Storage' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy the folder path' })).toBeVisible()
})

test('a reload keeps the sheets and the tray, and starts the request empty', async ({ page }) => {
  await open(page)
  await goTo(page, 'Statistics')
  await page.reload()
  await expect(current(page)).toHaveText('Statistics')
  await results(page)
  await expect(page.locator('main section').filter({ hasText: 'a knight on a hill' }).first().locator('[data-tile]')).toHaveCount(4)
  await expect(page.locator('footer')).toContainText('Tray1')
  await goTo(page, 'Generate')
  await expect(page.locator('aside ul button')).toHaveCount(0)
  await expect(page.locator('aside').getByLabel('Prompt', { exact: true })).toHaveValue('')
  await expect(page.locator('aside').getByLabel('Negative prompt', { exact: true })).toHaveValue('blurry')
  await expect(station(page, 'Generate')).toBeVisible()
})
