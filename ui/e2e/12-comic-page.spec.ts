import { expect, test, type Page } from '@playwright/test'

import { current, makeSheet, open, settled, sheets } from './helpers'

// A comic page made from the tray, opened in Letter, kept so that it opens again as a page.
test.describe.configure({ mode: 'serial' })

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Make a comic page' })
const header = (page: Page) => page.locator('header')
const badges = (page: Page) => page.getByLabel(/^In panel \d$/)

async function library(page: Page) {
  return (await (await page.request.get('/nyxdiffusion/library')).json()) as {
    tray: { id: string; params: { page?: { project: string; number: number } } }[]
  }
}

/** Five pictures in work, from two sheets. */
async function fivePicked(page: Page) {
  await makeSheet(page.request, 'a harbour at dawn', 3)
  await makeSheet(page.request, 'a quiet library', 2)
  const [second, first] = await sheets(page.request)
  const ids = [...first.pictures, ...second.pictures].map((picture) => picture.id)
  for (const id of ids) expect((await page.request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  // One of them after hires fix: the page takes its newest version, which has an id of its own.
  const { settings } = (await (await page.request.get('/nyxdiffusion/options')).json()) as { settings: { finish?: unknown } }
  expect((await page.request.post('/nyxdiffusion/finish', { data: { ids: [ids[0]], how: settings.finish ?? {} } })).ok()).toBe(true)
  await settled(page.request)
  expect((await page.request.post('/nyxdiffusion/mark', { data: { id: ids[0], picked: true } })).ok()).toBe(true) // hires fix took it off the tray
  const done = (await (await page.request.get('/nyxdiffusion/library')).json()) as { tray: { id: string; clean: string }[] }
  expect(done.tray.find((entry) => entry.id === ids[0])!.clean).not.toBe(ids[0])
  return ids
}

test('Make a comic page: order, layouts, preview, Letter, Undo, Keep, Open the page', async ({ page }) => {
  const ids = await fivePicked(page)
  await open(page)
  await page.locator('footer').getByRole('button', { name: 'With these' }).click()
  const button = page.getByRole('menu', { name: 'With these' }).getByRole('menuitem', { name: 'Make a comic page…' })
  await expect(button).toBeEnabled()
  await button.click()

  // 1. The pictures in work, none ticked.
  const pictures = dialog(page).getByRole('group', { name: 'Tray pictures' }).getByRole('checkbox')
  await expect(pictures).toHaveCount((await library(page)).tray.filter((entry) => !entry.params.page).length)
  await expect(dialog(page)).toContainText('Tray pictures · 0 chosen')
  await expect(dialog(page)).toContainText('Choose pictures first.')
  await expect(dialog(page).getByRole('button', { name: 'Open in Letter' })).toBeDisabled()

  // 2. Numbers in the order of clicks; unticking renumbers; a fifth is taken too.
  const box = (index: number) => pictures.nth(index)
  for (const index of [0, 1, 2]) await box(index).click()
  await expect(box(2)).toHaveAccessibleName(/panel 3$/)
  await box(1).click()
  await expect(box(2)).toHaveAccessibleName(/panel 2$/)
  await box(1).click()
  await expect(box(1)).toHaveAccessibleName(/panel 3$/)
  await box(3).click()
  await box(4).click()
  await expect(dialog(page)).toContainText('Panels · for 5 pictures')
  await expect(dialog(page).getByRole('radio', { name: 'Two, one, two' }).or(dialog(page).getByTitle('Two, one, two')).first()).toBeVisible()
  await box(4).click()
  await box(3).click()
  await expect(dialog(page)).toContainText('Tray pictures · 3 chosen')

  // 3. The three-panel layouts, the first chosen; the preview numbers its panels.
  await expect(dialog(page)).toContainText('Panels · for 3 pictures')
  const layouts = dialog(page).getByRole('radiogroup', { name: 'Layouts' }).getByRole('radio')
  await expect(layouts.first()).toHaveAttribute('aria-checked', 'true')
  await expect(dialog(page).getByLabel('The page').locator('img')).toHaveCount(3)

  // 4. Letter on the comic page, filled in order, said on the status line.
  await dialog(page).getByRole('button', { name: 'Open in Letter' }).click()
  await expect(current(page)).toHaveText('Letter')
  await expect(page.locator('footer').getByText(/^A page of 3 pictures. Write on it, then save it./)).toBeVisible({ timeout: 30_000 })

  // 5. The pictures in work, with the three numbered.
  await expect(page.getByRole('tab', { name: 'Tray' })).toHaveAttribute('aria-selected', 'true')
  await expect(badges(page)).toHaveCount(3)
  // The order of the panels is the order of the clicks: the second picture ticked last is panel 3.
  await expect(page.getByRole('button', { name: /./ }).filter({ has: page.getByLabel('In panel 3') })).toHaveCount(1)

  // Undo gives back the page as it was (empty); redo the filled one.
  await header(page).getByRole('button', { name: 'Undo' }).click()
  await expect(badges(page)).toHaveCount(0)
  await header(page).getByRole('button', { name: 'Redo' }).click()
  await expect(badges(page)).toHaveCount(3)

  // 6. Exported into the tray: saved, then a new picture there that knows where its page is.
  const save = header(page).getByRole('button', { name: 'Save page' })
  const intoTray = async () => {
    await expect(save).toBeEnabled({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Into the tray' }).click()
  }
  await intoTray()
  await expect.poll(async () => (await library(page)).tray.filter((entry) => entry.params.page).length, { timeout: 30_000 }).toBe(1)
  const kept = (await library(page)).tray.find((entry) => entry.params.page)!
  expect(kept.params.page).toEqual({ project: 'comic', number: 1 })

  // Its tray panel: Open the page, Take out of work, no Fix and no Letter.
  await header(page).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(current(page)).not.toHaveText('Letter')
  // The kept page's thumbnail in the tray, found by its picture.
  const thumb = page.locator('footer').getByRole('button', { name: /^Seed/ }).filter({ has: page.locator(`img[src*="${kept.id}"]`) })
  await thumb.hover()
  const panel = page.locator('[data-tray-panel]')
  await expect(panel.getByRole('button', { name: 'Open the page' })).toBeVisible()
  // Its line names it as a comic page, with no seed.
  await expect(panel.locator('p').first()).toHaveText(/ · comic page$/)
  await expect(panel.locator('p').first()).not.toContainText('seed')
  await expect(panel.getByRole('button', { name: 'Remove from tray' })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Fix', exact: true })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: 'Letter', exact: true })).toHaveCount(0)

  // 7. Another page goes after it, as page 2.
  await page.locator('footer').getByRole('button', { name: 'With these' }).click()
  await page.getByRole('menu', { name: 'With these' }).getByRole('menuitem', { name: 'Make a comic page…' }).click()
  await expect(pictures).toHaveCount((await library(page)).tray.filter((entry) => !entry.params.page).length) // the kept page is not offered
  await pictures.nth(3).click()
  await pictures.nth(4).click()
  await expect(dialog(page)).toContainText('Panels · for 2 pictures')
  await expect(dialog(page)).not.toContainText('The page open in Letter is saved into its comic first.')
  await dialog(page).getByRole('button', { name: 'Open in Letter' }).click()
  await expect(page.locator('footer').getByText(/^A page of 2 pictures. Write on it, then save it./)).toBeVisible({ timeout: 30_000 })
  await intoTray()
  await expect.poll(async () => (await library(page)).tray.filter((entry) => entry.params.page).map((entry) => entry.params.page!.number).sort(), { timeout: 30_000 }).toEqual([1, 2])

  // Open the page of the first: its three panels come back.
  await header(page).getByRole('button', { name: 'Close', exact: true }).click()
  await thumb.hover()
  await panel.getByRole('button', { name: 'Open the page' }).click()
  await expect(current(page)).toHaveText('Letter')
  await expect(page.locator('footer').getByText(/^Opened comic \/ page 1/)).toBeVisible({ timeout: 30_000 })
  await expect(badges(page)).toHaveCount(3)
  // Undo gives back the page Letter held before (page 02's two pictures).
  await header(page).getByRole('button', { name: 'Undo' }).click()
  await expect(badges(page)).toHaveCount(2)
  // Kept now, it is page 02 again, saved in its own place: no new number.
  await intoTray()
  await expect.poll(async () => (await library(page)).tray.filter((entry) => entry.params.page).map((entry) => entry.params.page!.number).sort(), { timeout: 30_000 }).toEqual([1, 2, 2])
  await expect(page.locator('footer').getByText(/^Replaced /)).toBeVisible()
  expect(ids).toHaveLength(5)
})

test('[LETTER-005] Undo of a new comic page gives back the bubbles of the page before; between picture and page nothing is lost', async ({ page }) => {
  await fivePicked(page)
  await open(page)
  const make = async () => {
    await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Generate' }).click()
    await page.locator('footer').getByRole('button', { name: 'With these' }).click()
    await page.getByRole('menu', { name: 'With these' }).getByRole('menuitem', { name: 'Make a comic page…' }).click()
    const pictures = dialog(page).getByRole('group', { name: 'Tray pictures' }).getByRole('checkbox')
    await pictures.nth(0).click()
    await pictures.nth(1).click()
    await dialog(page).getByRole('button', { name: 'Open in Letter' }).click()
    await expect(page.locator('footer').getByText(/^A page of 2 pictures. Write on it, then save it./)).toBeVisible({ timeout: 30_000 })
  }
  await make()
  const objects = page.getByRole('list', { name: 'Objects' }).getByRole('listitem')
  const picture = page.locator('[data-letter-canvas] img')
  const bubble = async (text: string) => {
    const box = (await picture.boundingBox())!
    await page.keyboard.press('b')
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.1)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.15)
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.2)
    await page.mouse.up()
    const drawn = page.waitForResponse((answer) => answer.url().endsWith('/render') && answer.request().postData()!.includes(text))
    await page.getByLabel('Text on the picture').fill(text)
    await page.getByLabel('Text on the picture').press('Enter')
    await drawn
    await expect(objects.filter({ hasText: text })).toHaveCount(1)
    await page.keyboard.press('Escape')
  }
  await bubble('First page')
  await make()
  await expect(objects.filter({ hasText: 'First page' })).toHaveCount(0)
  await header(page).getByRole('button', { name: 'Undo' }).click()
  await page.keyboard.press('v')
  await expect(objects.filter({ hasText: 'First page' })).toHaveCount(1)

  // A bubble on the picture, then Undo while the page is shown, and Redo: it is there again.
  const plain = page.waitForResponse((answer) => answer.url().endsWith('/render') && !answer.request().postData()!.includes('First page'))
  await page.getByRole('button', { name: 'Picture', exact: true }).first().click()
  await plain
  await bubble('On the picture')
  await page.getByRole('button', { name: 'Comic page', exact: true }).first().click()
  await page.keyboard.press('v')
  await expect(objects.filter({ hasText: 'First page' })).toHaveCount(1)
  await header(page).getByRole('button', { name: 'Undo' }).click()
  await page.keyboard.press('v')
  await expect(objects.filter({ hasText: 'On the picture' })).toHaveCount(0)
  await header(page).getByRole('button', { name: 'Redo' }).click()
  await expect(objects.filter({ hasText: 'On the picture' })).toHaveCount(1)
})

test('[LETTER-026] Undo of a new comic page gives back the former page in its place, not as another one', async ({ page }) => {
  await fivePicked(page)
  await open(page)
  const make = async () => {
    await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Generate' }).click()
    await page.locator('footer').getByRole('button', { name: 'With these' }).click()
    await page.getByRole('menu', { name: 'With these' }).getByRole('menuitem', { name: 'Make a comic page…' }).click()
    const pictures = dialog(page).getByRole('group', { name: 'Tray pictures' }).getByRole('checkbox')
    await pictures.nth(0).click()
    await pictures.nth(1).click()
    await dialog(page).getByRole('button', { name: 'Open in Letter' }).click()
    await expect(page.locator('footer').getByText(/^A page of 2 pictures. Write on it, then save it./)).toBeVisible({ timeout: 30_000 })
  }
  await make()
  await header(page).getByRole('button', { name: 'Save page' }).click()
  const open_ = page.getByRole('region', { name: 'Pages of the comic' }).locator('[aria-current=page]')
  await expect(open_).toHaveCount(1)
  const name = await open_.getAttribute('aria-label')
  await make()
  await expect(open_).toHaveCount(0)
  await header(page).getByRole('button', { name: 'Undo' }).click()
  await expect(open_).toHaveAttribute('aria-label', name!)
})
