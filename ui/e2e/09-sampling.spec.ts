import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, notice, open, settled } from './helpers'

// The sampling options section of the request form, what blocks it, the hint strip
// and the sampling axis of Compare. The fake host lists every option but skip-layer guidance
// (that one is ComfyUI's own), as an SDXL host does.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside:not([aria-label="The chosen model"])').first()
const form = (page: Page) => page.getByRole('region', { name: 'Generation settings' })
const section = (page: Page) => form(page).getByRole('group', { name: 'Sampling options' })
const header = (page: Page) => form(page).getByRole('button', { name: /^Sampling options/ })
const settingsButton = (page: Page) => panel(page).getByRole('button', { name: /^Generation settings: / })
const makeButton = (page: Page) => page.getByRole('button', { name: /^Generate / })
const option = (page: Page, label: string) => section(page).getByRole('switch', { name: label, exact: true })

/** Compose with words and nothing else of an earlier file: no regions, no second model, no option on. */
async function compose(page: Page) {
  await open(page)
  await goTo(page, 'Generate')
  const off = panel(page).getByRole('button', { name: 'Remove regions' })
  if (await off.count()) await off.click()
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a lighthouse at dusk')
  // Options come back with the last sheet's settings, as the rest of the form does.
  await allOff(page)
}

/** The request form open at its sampling options. */
async function openSection(page: Page) {
  if (!(await form(page).count())) await settingsButton(page).click()
  if ((await header(page).getAttribute('aria-expanded')) !== 'true') await header(page).click()
  await expect(section(page)).toBeVisible()
}

/** Turn every option that is on off again, and fold the section. */
async function allOff(page: Page) {
  await openSection(page)
  for (const name of await section(page).getByRole('switch', { checked: true }).all()) await name.click()
  // Folded again, as the page starts.
  await header(page).click()
  await page.keyboard.press('Escape')
}

test('criterion 1: nothing on, one folded row at the end of the form, the sentence as before', async ({ page }) => {
  await compose(page)
  const before = await settingsButton(page).innerText()
  await settingsButton(page).click()
  await expect(header(page)).toHaveAttribute('aria-expanded', 'false')
  expect(Math.round((await header(page).boundingBox())!.height)).toBe(32)
  // The last block of the form, after More like this.
  const text = await form(page).innerText()
  expect(text.indexOf('More like this')).toBeLessThan(text.indexOf('Sampling options'))
  await expect(section(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  expect(await settingsButton(page).innerText()).toBe(before)
  expect(before).not.toMatch(/HyperTile|FreeU|SAG|PAG/)
})

test('criterion 2: HyperTile on with its defaults, in the sentence and the request; the tile size held to 2048', async ({ page, request }) => {
  await compose(page)
  await openSection(page)
  // An SDXL host: the UNet's options are listed, skip-layer guidance is not.
  await expect(option(page, 'FreeU')).toBeVisible()
  await expect(option(page, 'Skip-layer guidance')).toHaveCount(0)
  await option(page, 'HyperTile').click()
  await expect(section(page).getByLabel('Tile size')).toHaveValue('256')
  await expect(section(page).getByLabel('Swap size')).toHaveValue('2')
  await expect(section(page).getByLabel('Max depth')).toHaveValue('1')
  await expect(section(page).getByRole('switch', { name: 'Scale depth' })).not.toBeChecked()
  await expect(header(page)).toContainText('· HyperTile')
  await page.keyboard.press('Escape')
  await expect(settingsButton(page)).toContainText(/· HyperTile$/)

  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  await makeButton(page).click()
  const body = (await sent).postDataJSON() as { request: { sampling?: unknown } }
  expect(body.request.sampling).toEqual({ hypertile: true })
  await settled(request)
  await goTo(page, 'Generate')

  // A tile size past the limit is held to it, and only the changed setting goes into the request.
  await openSection(page)
  const tile = section(page).getByLabel('Tile size')
  await tile.fill('4000')
  await tile.press('Enter')
  await expect(tile).toHaveValue('2048')
  await expect(section(page).getByRole('button', { name: 'Back to its defaults' })).toBeVisible()
  await section(page).getByRole('button', { name: 'Back to its defaults' }).click()
  await expect(tile).toHaveValue('256')
  await allOff(page)
})

test('criterion 5: regions win; an option turned off with Undo, Perp-Neg greyed at any regions', async ({ page }) => {
  await compose(page)
  await openSection(page)
  await option(page, 'SAG').click()
  await settingsButton(page).click()

  await panel(page).getByRole('button', { name: 'Split the frame' }).click()
  await expect(page.getByText('Regional Prompter · 2 regions')).toBeVisible()
  // Splitting keeps nothing apart: SAG stays on, Perp-Neg is greyed with its line.
  await openSection(page)
  await expect(option(page, 'SAG')).toBeChecked()
  await expect(option(page, 'Perp-Neg')).toBeDisabled()
  await expect(section(page)).toContainText('Not with regions.')
  await settingsButton(page).click()

  // Keep the parts apart above 0: SAG goes off, with Undo.
  await page.getByRole('main').getByRole('button', { name: /^Advanced/ }).click()
  const apart = page.getByText('Region isolation', { exact: true }).locator('xpath=ancestor::*[.//*[@role="slider"]][1]').getByRole('slider')
  await apart.focus()
  await page.keyboard.press('ArrowRight')
  await expect(notice(page)).toContainText('SAG is off: it can’t go with regions kept apart.')
  await expect(apart).toHaveAttribute('aria-valuenow', '0.5')
  // The split stays as it is; the option is greyed with its line.
  await openSection(page)
  await expect(option(page, 'SAG')).not.toBeChecked()
  await expect(option(page, 'SAG')).toBeDisabled()
  await expect(section(page)).toContainText('Not with regions kept apart.')
  await settingsButton(page).click()

  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(apart).toHaveAttribute('aria-valuenow', '0')
  await openSection(page)
  await expect(option(page, 'SAG')).toBeChecked()
  await settingsButton(page).click()
  await panel(page).getByRole('button', { name: 'Remove regions' }).click()
  await allOff(page)
})

test('criterion 7: a second model going on turns the section off, and an option on stops Go on with', async ({ page }) => {
  await compose(page)
  await settingsButton(page).click()
  const second = form(page).getByRole('group', { name: 'A second model' })
  await second.getByRole('button', { name: 'Go on with' }).click()
  await openSection(page)
  await expect(form(page)).toContainText('Not while continuing with a second model. Set it to None first.')
  await expect(option(page, 'PAG')).toBeDisabled()
  await second.getByRole('button', { name: 'None' }).click()

  await option(page, 'PAG').click()
  await expect(second.getByRole('button', { name: 'Go on with' })).toBeDisabled()
  await expect(form(page)).toContainText('Not with sampling options: turn them off first.')
  // Mixing in goes with an option.
  await expect(second.getByRole('button', { name: 'Mix in' })).toBeEnabled()
  await allOff(page)
})

test('criterion 9: the note tells of the field pointed at; nothing moves; no title tooltips', async ({ page }) => {
  await compose(page)
  await settingsButton(page).click()
  const strip = page.getByRole('note', { name: 'What the setting does' })
  await expect(strip).toHaveCount(0)
  const label = form(page).getByText('Schedule type', { exact: true })
  const schedule = form(page).getByRole('combobox', { name: 'Schedule type' })
  // In view first: the form scrolls inside itself, and the pointer must not be what moves it.
  await label.scrollIntoViewIfNeeded()
  const before = await schedule.boundingBox()
  const value = (await schedule.innerText()).trim()
  await label.hover()
  await expect(strip).toContainText(`Schedule type · ${value}`)
  await expect(strip).toContainText('How the steps are spaced')
  expect(await schedule.boundingBox()).toEqual(before)
  await expect(form(page).locator('label[title]')).toHaveCount(0)

  // The schedule's list: every value with its line, the chosen one marked.
  await schedule.click()
  const list = page.getByRole('listbox')
  await expect(list.getByRole('option', { name: /Karras/ }).first()).toContainText('More steps near the end')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
})

test('criterion 11: the sampling axis, one option at several values and several options side by side', async ({ page }) => {
  await compose(page)
  await goTo(page, 'X/Y/Z plot')
  await choose(page, page.getByRole('combobox', { name: 'X axis' }), 'Sampling option')
  await choose(page, page.getByRole('combobox', { name: 'Option', exact: true }), /^PAG/)
  await expect(page.getByRole('combobox', { name: 'Setting', exact: true })).toHaveText(/scale/i)
  const add = page.getByLabel('X axis: add a value')
  const run = page.locator('aside').getByRole('button', { name: /^Generate/ })
  await page.getByRole('button', { name: 'off', exact: true }).click()
  await add.fill('1.5, 3, 200')
  await add.press('Enter')
  await expect(page.getByText('200 is outside 0 to 100.').first()).toBeVisible()
  await expect(run).toBeDisabled()
  await page.getByRole('button', { name: 'Remove 200' }).click()
  await add.fill('6')
  await add.press('Enter')
  let sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/matrix') && asking.method() === 'POST')
  await expect(run).toHaveText('Generate 4 pictures')
  await run.click()
  let body = (await sent).postDataJSON() as { x: unknown }
  expect(body.x).toEqual({ kind: 'sampling', option: 'pag', setting: 'scale', values: 'off\n1.5\n3\n6' })
  await settled(page.request)
  const sheets = page.locator('main')
  await expect(sheets.getByText('PAG scale', { exact: true }).first()).toBeVisible()

  // TCFG has no setting to vary: off and on only.
  await choose(page, page.getByRole('combobox', { name: 'Option', exact: true }), /^TCFG/)
  await expect(page.getByRole('combobox', { name: 'Setting', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'X axis: a range' })).toHaveCount(0)
  await add.fill('5')
  await add.press('Enter')
  await expect(page.getByText('TCFG: off and on only.').first()).toBeVisible()

  // Several options: from the list or typed, with the original beside them.
  await page.getByRole('radio', { name: 'Several options' }).click()
  await page.getByLabel('With the original beside them').check()
  await add.fill('Nothing')
  await add.press('Enter')
  await expect(page.getByText('“Nothing” is not a sampling option.').first()).toBeVisible()
  await add.press('Backspace')
  await page.getByRole('button', { name: 'X axis: choose from the list' }).click()
  await page.getByRole('option', { name: 'FreeU', exact: true }).click()
  await page.getByRole('option', { name: 'PAG', exact: true }).click()
  await page.keyboard.press('Escape')
  sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/matrix') && asking.method() === 'POST')
  await expect(run).toHaveText('Generate 3 pictures')
  await run.click()
  body = (await sent).postDataJSON() as { x: unknown }
  expect(body.x).toEqual({ kind: 'sampling', values: '-\nFreeU\nPAG' })
  await settled(page.request)
  await expect(sheets.getByText('Sampling option', { exact: true }).first()).toBeVisible()
  await choose(page, page.getByRole('combobox', { name: 'X axis' }), 'Added to the prompt')
})
