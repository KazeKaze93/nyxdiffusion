import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open } from './helpers'

// Handoff 17: regions as bands, a 2 × 2 grid or painted parts, and cards per part. The fake
// host reads no pose, so From the pose is checked on the hosts themselves.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const words = (page: Page, part: number) => page.getByRole('textbox', { name: new RegExp(`^Words of part ${part},`) })
const sheetButton = (page: Page) => page.getByRole('button', { name: /^Make a sheet of / })

/** Compose with the frame split anew, its editor open. */
async function split(page: Page) {
  await open(page)
  await goTo(page, 'Compose')
  if (await panel(page).getByRole('button', { name: 'Take the regions off' }).count()) {
    await panel(page).getByRole('button', { name: 'Take the regions off' }).click()
  }
  await panel(page).getByRole('button', { name: 'Split the frame' }).click()
  await expect(page.getByText('Regions · 2 parts')).toBeVisible()
}

test('kinds: a grid has four parts and a cross, paint starts from it, bands take it back', async ({ page }) => {
  await split(page)
  await panel(page).getByLabel('Your own words').fill('four friends at a table')
  await words(page, 1).fill('red hair')
  await words(page, 2).fill('blue hair')

  // From the pose needs a Pose reference.
  await expect(page.getByRole('button', { name: 'From the pose' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'From the pose' })).toHaveAttribute('title', 'Put a Pose reference in the request first.')

  await page.getByRole('button', { name: 'Grid 2 × 2' }).click()
  await expect(notice(page)).toContainText('A grid has four parts: parts 3 and 4 added.')
  await expect(page.getByText('Regions · 4 parts')).toBeVisible()
  for (const name of ['Top left', 'Top right', 'Bottom left', 'Bottom right']) await expect(page.getByText(name, { exact: true })).toBeVisible()
  await expect(words(page, 1)).toHaveValue('red hair')
  await expect(panel(page)).toContainText('Grid · 50 : 50 across, 50 : 50 down')
  await expect(page.getByRole('button', { name: 'Side by side' })).toHaveCount(0)

  // The cross moves both shares, 10 % at the least.
  const cross = page.getByRole('slider', { name: 'The cross of the grid' })
  await expect(cross).toBeVisible()
  await page.waitForTimeout(300) // the editor settles before the drag
  const box = (await cross.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x - 150, box.y - 150, { steps: 5 })
  await page.mouse.move(box.x - 600, box.y - 600, { steps: 5 })
  await page.mouse.up()
  await expect(panel(page)).toContainText('Grid · 10 : 90 across, 10 : 90 down')
  await expect(page.getByText('Top left', { exact: true }).locator('xpath=..')).toContainText('1%')
  await page.getByRole('button', { name: 'Make them equal' }).click()
  await expect(panel(page)).toContainText('Grid · 50 : 50 across, 50 : 50 down')

  // Paint: the map is the grid's, every part painted a quarter.
  await words(page, 3).fill('green hair')
  await words(page, 4).fill('white hair')
  await page.getByRole('button', { name: 'Paint', exact: true }).click()
  await expect(panel(page)).toContainText('Painted · 4 parts')
  await expect(page.getByText('Part 3', { exact: true })).toBeVisible()
  await expect(page.getByText('Part 1', { exact: true }).locator('xpath=..')).toContainText('25%')

  // A stroke of part 1 across the bottom takes from parts 3 and 4; Ctrl+Z gives it back.
  const frame = page.getByLabel('The painted parts').locator('xpath=..')
  const area = (await frame.boundingBox())!
  await page.mouse.move(area.x + area.width * 0.1, area.y + area.height * 0.8)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width * 0.9, area.y + area.height * 0.8, { steps: 10 })
  await page.mouse.up()
  await expect(page.getByText('Part 1', { exact: true }).locator('xpath=..')).not.toContainText('25%')
  await page.keyboard.press('Control+z')
  await expect(page.getByText('Part 1', { exact: true }).locator('xpath=..')).toContainText('25%')

  // Clear the paint: nothing painted stops the sheet; Undo brings the painting back.
  await page.getByRole('button', { name: 'Clear the paint' }).click()
  await expect(notice(page)).toContainText('Paint cleared.')
  await expect(page.getByText('Part 1 has nothing painted.').first()).toBeVisible()
  await expect(sheetButton(page)).toBeDisabled()
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText('Part 1 has nothing painted.')).toHaveCount(0)
  await expect(sheetButton(page)).toBeEnabled()

  // The painted request as it is sent: the map a grayscale PNG the server takes.
  await page.keyboard.press('Escape')
  await expect(panel(page).getByRole('button', { name: /settings of the next sheet/ })).toContainText('· regions 4, painted')
  const sent = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/sheet') && answer.request().method() === 'POST')
  await sheetButton(page).click()
  const answer = await sent
  expect(answer.status()).toBe(200)
  const body = answer.request().postDataJSON() as { request: { regions: { layout: string; map: string } } }
  expect(body.request.regions.layout).toBe('paint')
  expect(Buffer.from(body.request.regions.map, 'base64').subarray(1, 4).toString()).toBe('PNG')

  // Back to bands: the painting is gone, with Undo; the four parts stay.
  await goTo(page, 'Compose')
  await panel(page).getByRole('button', { name: /^Open the regions:/ }).click()
  await page.getByRole('button', { name: 'Bands' }).click()
  await expect(notice(page)).toContainText('The painting is gone.')
  await expect(panel(page)).toContainText('Side by side · 25 : 25 : 25 : 25')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(panel(page)).toContainText('Painted · 4 parts')
})

test('cards go to a part: badges on the tile, a row in the panel, the part\'s words composed', async ({ page }) => {
  await split(page)
  await panel(page).getByLabel('Your own words').fill('two knights')
  await words(page, 1).fill('red hair')
  await words(page, 2).fill('blue hair')
  await expect(words(page, 2).locator('xpath=../../..')).toContainText('Choose cards in the grid')
  // The link closes the editor and sets the target to that part.
  await words(page, 2).locator('xpath=../../..').getByRole('button', { name: 'Choose cards in the grid' }).click()
  const row = page.getByRole('toolbar', { name: 'Cards go to' })
  await expect(row.getByRole('button', { name: 'Right' })).toHaveAttribute('aria-pressed', 'true')
  await expect(row).toContainText('A click puts a card into part 2 · Right')

  const coat = page.getByRole('button', { name: /^Red Coat/ }).first()
  await coat.click()
  await expect(coat).toContainText('2')
  await expect(page.getByLabel('In part 2')).toBeVisible()
  await expect(panel(page)).toContainText('Right')
  await expect(panel(page).getByRole('button', { name: 'Take Red Coat out of part 2' })).toBeVisible()
  await expect(panel(page)).toContainText('Chosen cards, in prompt order0')

  // Alt+0 the whole frame: the same card goes there too.
  await coat.focus()
  await page.keyboard.press('Alt+0')
  await expect(row.getByRole('button', { name: 'Whole frame' })).toHaveAttribute('aria-pressed', 'true')
  await coat.click()
  await expect(panel(page)).toContainText('Chosen cards, in prompt order1')

  // The editor's part names its cards.
  await panel(page).getByRole('button', { name: /^Open the regions:/ }).click()
  await expect(words(page, 2).locator('xpath=../../..')).toContainText('Cards: Red Coat')
  await page.keyboard.press('Escape')

  const sent = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/sheet') && answer.request().method() === 'POST')
  await sheetButton(page).click()
  const answer = await sent
  expect(answer.status()).toBe(200)
  const body = answer.request().postDataJSON() as { request: { regions: { cards: { name: string }[][] } } }
  expect(body.request.regions.cards.map((list) => list.map((card) => card.name))).toEqual([[], ['OUTFIT_Red_Coat']])

  // Regions taken off: the row is gone, and Undo brings the part's card back.
  await goTo(page, 'Compose')
  await panel(page).getByRole('button', { name: 'Take the regions off' }).click()
  await expect(page.getByRole('toolbar', { name: 'Cards go to' })).toHaveCount(0)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByLabel('In part 2')).toBeVisible()
  await panel(page).getByRole('button', { name: 'Take the regions off' }).click()
})
