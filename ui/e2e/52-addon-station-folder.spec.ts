import { expect, test, type Page } from '@playwright/test'

import { current, goTo, open, results, zipOf } from './helpers'

// The folder of the stations of add-ons: every station listed, the pinned ones first, then the
// others by name; a pin puts a station in the rail after the folder, as many as there is room
// for (the rest stay "In folder"); from eight on, a field finds a station; Settings orders the
// pins; a pin whose add-on is off or gone stays, unavailable, and its page says why.
test.describe.configure({ mode: 'serial' })

const NAMES = ['Atlas', 'Brush box', 'Colour wheel', 'Dots', 'Easel', 'Frames', 'Grid lab', 'Hues', 'Inks', 'Jars', 'Kites', 'Lines']
const PAGE = '<!doctype html><p>a page</p>'
const name = (label: string) => label.toLowerCase().replace(/ /g, '-')
const ADDON: Record<string, string> = {
  'nyxdiffusion-addon.json': JSON.stringify({ id: 'many-kit', name: 'Many kit', version: '1.0', api: 1, permissions: ['code'] }),
}
// In an order of their own, so that the list's order is its own doing.
for (const label of [...NAMES].reverse()) {
  ADDON[`stations/${name(label)}.json`] = JSON.stringify({ name: name(label), label, description: `The ${label.toLowerCase()} station.`, icon: 'shapes' })
  ADDON[`stations/${name(label)}/index.html`] = PAGE
}

const rail = (page: Page) => page.getByRole('navigation', { name: 'Stations' })
const folder = (page: Page) => rail(page).getByRole('button', { name: 'Add-on stations' })
const list = (page: Page) => page.getByRole('dialog', { name: 'Add-on stations' })
const rowNames = (page: Page, group: string) => list(page).getByRole('group', { name: group }).locator('[data-row-open] .font-medium')
const pinsInRail = (page: Page) => rail(page).locator('[data-group="addons"] > button:not([aria-label="Add-on stations"])')

test('the folder of the stations of add-ons: listed, pinned, fitted, found, ordered, unavailable', async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  await expect(folder(page)).toHaveCount(0)
  await goTo(page, 'Add-ons')
  await page.locator('input[type=file][accept^=".zip"]').setInputFiles({ name: 'many.zip', mimeType: 'application/zip', buffer: zipOf(ADDON) })
  await page.getByRole('button', { name: 'Trust and install' }).click()

  // All in the folder, none in the rail; by their names; a field to find them by.
  await folder(page).click()
  await expect(list(page)).toContainText('12 available')
  await expect(rowNames(page, 'Other stations')).toHaveText(NAMES)
  await expect(pinsInRail(page)).toHaveCount(0)
  const find = list(page).getByRole('searchbox', { name: 'Find a station' })
  await find.fill('MANY kit')
  await expect(rowNames(page, 'Other stations')).toHaveCount(12)
  await find.fill('wheel')
  await expect(rowNames(page, 'Other stations')).toHaveText(['Colour wheel'])
  await find.fill('nothing like it')
  await expect(list(page)).toContainText('No stations match.')
  await list(page).getByRole('button', { name: 'Clear search' }).click()
  await expect(rowNames(page, 'Other stations')).toHaveCount(12)

  // Pinned in the order pressed; the list stays open; the pinned come first.
  for (const label of ['Kites', 'Atlas', 'Hues', 'Dots', 'Lines', 'Easel']) await list(page).getByRole('button', { name: `Pin ${label} to the rail` }).click()
  await expect(rowNames(page, 'Pinned')).toHaveText(['Kites', 'Atlas', 'Hues', 'Dots', 'Lines', 'Easel'])
  await expect(rowNames(page, 'Other stations')).toHaveText(['Brush box', 'Colour wheel', 'Frames', 'Grid lab', 'Inks', 'Jars'])
  await page.keyboard.press('Escape')
  await expect(list(page)).toHaveCount(0)
  await expect(pinsInRail(page)).toHaveText(['Kites', 'Atlas', 'Hues', 'Dots', 'Lines', 'Easel'].slice(0, await pinsInRail(page).count()))
  const tall = await pinsInRail(page).count()
  expect(tall).toBeGreaterThan(0)

  // A lower window: fewer in the rail, never the app's own stations pushed out; the rest "In folder".
  await page.setViewportSize({ width: 1280, height: 640 })
  await expect.poll(async () => pinsInRail(page).count()).toBeLessThan(tall)
  const low = await pinsInRail(page).count()
  await expect(rail(page).getByRole('button', { name: 'Settings' })).toBeInViewport()
  const nav = await rail(page).evaluate((element) => element.scrollHeight <= element.clientHeight)
  expect(nav).toBe(true)
  await folder(page).click()
  await expect(list(page).getByText('In folder')).toHaveCount(6 - low)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1600, height: 1000 })
  await expect(pinsInRail(page)).toHaveCount(tall)

  // Up and Down go from row to row; Enter opens; the station not in the rail marks the folder.
  await folder(page).click()
  await find.focus()
  await page.keyboard.press('ArrowDown')
  await expect(list(page).locator('[data-row-open]').first()).toBeFocused()
  await page.keyboard.press('End')
  await expect(list(page).locator('[data-row-open]').last()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('header')).toContainText('Jars')
  await expect(current(page)).toHaveText('Add-on stations')
  // Pinned from the top bar: its shortcut is now the one marked.
  // Pinned from the top bar, last: its shortcut is the one marked when the rail has room for it,
  // else the folder stays marked and the list says it is in the folder.
  await page.locator('header').getByRole('button', { name: 'Pin Jars to the rail' }).click()
  await expect(page.locator('header').getByRole('button', { name: 'Unpin Jars from the rail' })).toHaveAttribute('aria-pressed', 'true')
  await expect(rail(page).locator('[aria-current]')).toHaveText(tall >= 7 ? 'Jars' : 'Add-on stations')
  // With a pin fewer, Jars moves up into the rail and is marked there.
  await folder(page).click()
  for (const label of ['Lines', 'Easel']) await list(page).getByRole('button', { name: `Unpin ${label} from the rail` }).click()
  await page.keyboard.press('Escape')
  await expect(rail(page).locator('[aria-current]')).toHaveText(tall >= 5 ? 'Jars' : 'Add-on stations')

  // Settings orders the pins; the rail follows.
  await goTo(page, 'Settings')
  await page.getByRole('button', { name: 'Stations', exact: true }).click()
  const part = page.locator('[data-part-group="addon-stations"]')
  await expect(part.locator('li').first()).toContainText('Kites')
  await part.getByRole('button', { name: 'Move Atlas up' }).click()
  await expect(part.locator('li').first()).toContainText('Atlas')
  await expect(pinsInRail(page).first()).toHaveText('Atlas')
  await part.getByRole('button', { name: 'Unpin Kites from the rail' }).click()
  await expect(pinsInRail(page)).not.toContainText(['Kites'])

  // Off: the pins stay, unavailable; the page says why and leads to Add-ons.
  await goTo(page, 'Add-ons')
  await page.getByRole('switch', { name: /Many kit/ }).click()
  await expect(pinsInRail(page)).toHaveCount(0)
  await folder(page).click()
  await expect(list(page)).toContainText('0 available')
  await expect(list(page)).toContainText('No add-on stations are available.')
  await expect(rowNames(page, 'Unavailable')).toHaveText(['Atlas', 'Hues', 'Dots', 'Jars'])
  await expect(list(page).getByRole('group', { name: 'Unavailable' })).toContainText('Switched off')
  await page.keyboard.press('Escape')
  await page.evaluate(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'station:many-kit:atlas' }))`)
  await page.reload()
  await expect(page.getByText('This station’s add-on is switched off.')).toBeVisible()
  await page.getByRole('button', { name: 'Manage add-ons' }).click()
  await expect(current(page)).toHaveText('Add-ons')

  // Gone: the pins stay, "Not installed", with the words they had.
  const card = page.locator('article').filter({ hasText: 'Many kit' })
  await card.getByRole('button', { name: /^More/ }).click()
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await card.getByRole('button', { name: 'Delete permanently' }).click()
  await expect.poll(async () => (await (await request.get('/nyxdiffusion/addons')).json()).addons.some((addon: { id: string }) => addon.id === 'many-kit')).toBe(false)
  await folder(page).click()
  await expect(list(page).getByRole('group', { name: 'Unavailable' })).toContainText('Not installed')
  await expect(list(page).getByRole('group', { name: 'Unavailable' })).toContainText('From Many kit')
  // Unpinned, all of them: no folder is left.
  for (const label of ['Atlas', 'Hues', 'Dots', 'Jars']) await list(page).getByRole('button', { name: `Unpin ${label} from the rail` }).click()
  await page.keyboard.press('Escape')
  await results(page)
  await expect(folder(page)).toHaveCount(0)
  // The rail follows a press at once, the server a moment later.
  await expect.poll(async () => (await (await request.get('/nyxdiffusion/setup')).json()).setup?.addonPins ?? []).toEqual([])
})
