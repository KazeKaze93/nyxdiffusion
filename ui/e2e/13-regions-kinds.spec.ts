import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open, splitFrame } from './helpers'

// Regions as bands, a 2 × 2 grid or painted parts, and cards per part. The fake
// host reads no pose, so From the pose is checked on the hosts themselves.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const words = (page: Page, part: number) => page.getByRole('textbox', { name: new RegExp(`^Prompt of region ${part},`) })
const part = (page: Page, number: number) => page.locator(`[data-region="${number}"]`)
const sheetButton = (page: Page) => page.getByRole('button', { name: /^Generate / })

/** Compose with the frame split anew, its editor open. */
async function split(page: Page) {
  await open(page)
  await goTo(page, 'Generate')
  if (await panel(page).getByRole('button', { name: 'Remove regions' }).count()) {
    await panel(page).getByRole('button', { name: 'Remove regions' }).click()
  }
  await splitFrame(page)
  await expect(page.getByText('Regional Prompter · 2 regions')).toBeVisible()
}

test('kinds: a grid has four parts and a cross, the mask starts from it, columns take it back', async ({ page }) => {
  await split(page)
  await panel(page).getByLabel('Prompt', { exact: true }).fill('four friends at a table')
  await words(page, 1).fill('red hair')
  await words(page, 2).fill('blue hair')

  // From the pose needs a Pose reference.
  await expect(page.getByRole('button', { name: 'From the pose' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'From the pose' })).toHaveAttribute('title', 'Add a Pose reference first.')

  await page.getByRole('button', { name: 'Grid 2 × 2' }).click()
  await expect(notice(page)).toContainText('A grid has four regions: 3, 4 added.')
  await expect(page.getByText('Regional Prompter · 4 regions')).toBeVisible()
  for (const name of ['Top left', 'Top right', 'Bottom left', 'Bottom right']) await expect(page.getByText(name, { exact: true })).toBeVisible()
  await expect(words(page, 1)).toHaveValue('red hair')
  await expect(panel(page)).toContainText('Grid · 50 : 50 across, 50 : 50 down')
  await expect(page.getByRole('button', { name: 'Columns' })).toHaveAttribute('aria-pressed', 'false')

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

  // Mask: the map is the grid's, every part painted a quarter.
  await words(page, 3).fill('green hair')
  await words(page, 4).fill('white hair')
  await page.getByRole('button', { name: 'Mask', exact: true }).click()
  await expect(panel(page)).toContainText('Mask · 4 regions')
  await expect(page.getByText('Region 3', { exact: true })).toBeVisible()
  await expect(page.getByText('Region 1', { exact: true }).locator('xpath=..')).toContainText('25%')

  // A stroke of part 1 across the bottom takes from parts 3 and 4; Ctrl+Z gives it back.
  const frame = page.getByLabel('The painted regions').locator('xpath=..')
  const area = (await frame.boundingBox())!
  await page.mouse.move(area.x + area.width * 0.1, area.y + area.height * 0.8)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width * 0.9, area.y + area.height * 0.8, { steps: 10 })
  await page.mouse.up()
  await expect(page.getByText('Region 1', { exact: true }).locator('xpath=..')).not.toContainText('25%')
  await page.keyboard.press('Control+z')
  await expect(page.getByText('Region 1', { exact: true }).locator('xpath=..')).toContainText('25%')

  // Clear the mask: nothing painted stops the sheet; Undo brings the painting back.
  await page.getByRole('button', { name: 'Clear the mask' }).click()
  await expect(notice(page)).toContainText('Mask cleared.')
  await expect(page.getByText('Region 1 has nothing painted.').first()).toBeVisible()
  await expect(sheetButton(page)).toBeDisabled()
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText('Region 1 has nothing painted.')).toHaveCount(0)
  await expect(sheetButton(page)).toBeEnabled()

  // The painted request as it is sent: the map a grayscale PNG the server takes.
  await page.keyboard.press('Escape')
  await expect(panel(page).getByRole('button', { name: /^Generation settings: / })).toContainText('· regions 4, mask')
  const sent = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/sheet') && answer.request().method() === 'POST')
  await sheetButton(page).click()
  const answer = await sent
  expect(answer.status()).toBe(200)
  const body = answer.request().postDataJSON() as { request: { regions: { layout: string; map: string } } }
  expect(body.request.regions.layout).toBe('paint')
  expect(Buffer.from(body.request.regions.map, 'base64').subarray(1, 4).toString()).toBe('PNG')

  // Back to columns: the mask is gone, with Undo; the four parts stay.
  await goTo(page, 'Generate')
  await panel(page).getByRole('button', { name: /^Open the regions:/ }).click()
  await page.getByRole('button', { name: 'Columns' }).click()
  await expect(notice(page)).toContainText('The mask is gone.')
  await expect(panel(page)).toContainText('Columns · 25 : 25 : 25 : 25')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(panel(page)).toContainText('Mask · 4 regions')
})

test('cards go to a part: badges on the tile, a row in the panel, the part\'s words composed', async ({ page }) => {
  await split(page)
  await panel(page).getByLabel('Prompt', { exact: true }).fill('two knights')
  await words(page, 1).fill('red hair')
  await words(page, 2).fill('blue hair')
  await expect(part(page, 2)).toContainText('Choose styles in the grid')
  // The link closes the editor and sets the target to that part.
  await part(page, 2).getByRole('button', { name: 'Choose styles in the grid' }).click()
  const row = page.getByRole('toolbar', { name: 'Styles go to' })
  await expect(row.getByRole('button', { name: 'Right' })).toHaveAttribute('aria-pressed', 'true')
  await expect(row).toContainText('A click puts a style into region 2 · Right')

  const coat = page.getByRole('button', { name: /^Red Coat/ }).first()
  await coat.click()
  await expect(coat).toContainText('2')
  await expect(page.getByLabel('In region 2')).toBeVisible()
  await expect(panel(page)).toContainText('Right')
  await expect(panel(page).getByRole('button', { name: 'Remove Red Coat from region 2' })).toBeVisible()
  await expect(panel(page)).toContainText('Styles and LoRAs0')

  // Alt+0 the whole frame: the same card goes there too.
  await coat.focus()
  await page.keyboard.press('Alt+0')
  await expect(row.getByRole('button', { name: 'Whole frame' })).toHaveAttribute('aria-pressed', 'true')
  await coat.click()
  await expect(panel(page)).toContainText('Styles and LoRAs1')

  // The editor's part names its cards.
  await panel(page).getByRole('button', { name: /^Open the regions:/ }).click()
  await expect(part(page, 2)).toContainText('Styles: Red Coat')
  await page.keyboard.press('Escape')

  const sent = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/sheet') && answer.request().method() === 'POST')
  await sheetButton(page).click()
  const answer = await sent
  expect(answer.status()).toBe(200)
  const body = answer.request().postDataJSON() as { request: { regions: { cards: { name: string }[][] } } }
  expect(body.request.regions.cards.map((list) => list.map((card) => card.name))).toEqual([[], ['OUTFIT_Red_Coat']])

  // Regions taken off: the row is gone, and Undo brings the part's card back.
  await goTo(page, 'Generate')
  await panel(page).getByRole('button', { name: 'Remove regions' }).click()
  await expect(page.getByRole('toolbar', { name: 'Styles go to' })).toHaveCount(0)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByLabel('In region 2')).toBeVisible()
  await panel(page).getByRole('button', { name: 'Remove regions' }).click()
})

test('[GEN-061] a painted mask replaced from the pose comes back by Undo', async ({ page, request }) => {
  const card = 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII='
  expect((await request.post('/nyxdiffusion/references/add?name=runner.png', { data: Buffer.from(card, 'base64') })).ok()).toBe(true)
  await split(page)
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'runner: press to use it' }).click()
  await panel(page).getByRole('button', { name: /^Open the regions:/ }).click()
  await words(page, 1).fill('red hair')
  await words(page, 2).fill('blue hair')
  await page.getByRole('button', { name: 'Mask', exact: true }).click()
  const share = page.getByText('Region 1', { exact: true }).locator('xpath=..')
  await expect(share).toContainText('50%')
  const frame = page.getByLabel('The painted regions').locator('xpath=..')
  const area = (await frame.boundingBox())!
  await page.mouse.move(area.x + area.width * 0.6, area.y + area.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width * 0.9, area.y + area.height * 0.5, { steps: 10 })
  await page.mouse.up()
  await expect(share).not.toContainText('50%')
  const painted = await share.innerText()
  // The figures of the pose: a map of two halves for them, as the host would read it.
  const map = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const context = canvas.getContext('2d')!
    context.fillStyle = 'rgb(1,1,1)'
    context.fillRect(0, 0, 32, 64)
    context.fillStyle = 'rgb(2,2,2)'
    context.fillRect(32, 0, 32, 64)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.route('**/regions/from-pose', (route) => route.fulfill({ json: { map, figures: 2, skeleton: '', note: '' } }))
  await page.getByRole('button', { name: 'From the pose' }).click()
  await expect(notice(page)).toContainText('The pose took the place of the painted mask.')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => share.innerText()).toBe(painted)
})
