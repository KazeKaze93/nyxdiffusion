import { expect, test, type Page } from '@playwright/test'

import { open, settled, sheets } from './helpers'

/* The frame every tool of Fix has around its picture: one zoom kept from tool to tool, one
 * comparison with the original, undo and redo always in their places, Keep only with something
 * to keep, and a variant judged without the marks. */

const tools = (page: Page) => page.getByRole('group', { name: 'Tool of the Fix station' })
const tool = (page: Page, name: string) => tools(page).getByRole('button', { name, exact: true }).click()
const zoom = (page: Page) => page.getByRole('group', { name: 'Zoom', exact: true })
const level = (page: Page) => page.getByRole('combobox', { name: 'Zoom level' })
const canvas = (page: Page) => page.locator('[data-canvas]')
const compare = (page: Page) => page.getByRole('group', { name: 'Compare with the original' })
const top = (page: Page, name: string) => page.locator('header').first().getByRole('button', { name, exact: true })
const keep = (page: Page) => top(page, 'Keep')
/** The picture of the canvas as it lies on the screen. */
const shown = async (page: Page) => (await canvas(page).locator('img').first().boundingBox())!

/** A picture of its own in Fix, with a tool open. */
async function opened(page: Page, request: import('@playwright/test').APIRequestContext, seed: number, id: string, size = { width: 768, height: 1024 }) {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a stone bridge', count: 1, ...size, seed, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript((kept) => {
    if (!sessionStorage.getItem('begun')) {
      sessionStorage.setItem('begun', '1')
      sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify(kept))
      localStorage.removeItem('nyxdiffusion.compare')
    }
  }, { station: 'fix', fixing: picture.id })
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  await tool(page, id)
  await expect(level(page)).toContainText('%')
  return picture.id as string
}

test('the zoom and the place looked at go from tool to tool; Fit fits anew in each', async ({ page, request }) => {
  await opened(page, request, 650001, 'img2img')
  const fitted = (await level(page).textContent())!
  await expect(zoom(page)).toContainText('768 × 1024')
  await expect(zoom(page).getByRole('button', { name: 'Fit' })).toHaveAttribute('aria-pressed', 'true')

  // 1:1: a pixel of the picture is a pixel of the screen.
  await zoom(page).getByRole('button', { name: '1:1' }).click()
  await expect(level(page)).toHaveText('100%')
  expect((await shown(page)).width).toBeCloseTo(768, 0)
  await expect(zoom(page).getByRole('button', { name: 'Fit' })).toHaveAttribute('aria-pressed', 'false')

  // From the list.
  await level(page).click()
  await page.getByRole('option', { name: '200%', exact: true }).click()
  await expect(level(page)).toHaveText('200%')
  const before = await shown(page)
  expect(before.width).toBeCloseTo(1536, 0)

  // The left button moves the picture here: nothing else is done with a press on it.
  const box = (await canvas(page).boundingBox())!
  await page.mouse.move(box.x + 300, box.y + 300)
  await page.mouse.down()
  await page.mouse.move(box.x + 420, box.y + 360, { steps: 4 })
  await page.mouse.up()
  const moved = await shown(page)
  expect(moved.x - before.x).toBeCloseTo(120, 0)
  expect(moved.y - before.y).toBeCloseTo(60, 0)

  // The same scale and the same point in the middle in tools drawn in quite other ways.
  const middle = async () => {
    const room = (await canvas(page).boundingBox())!
    const at = await shown(page)
    return [(room.x + room.width / 2 - at.x) / at.width, (room.y + room.height / 2 - at.y) / at.height]
  }
  const was = await middle()
  for (const name of ['Inpaint', 'Pixel art', 'Anatomy', 'Text', 'Adjust']) {
    await tool(page, name)
    await expect(level(page), name).toHaveText('200%')
    await expect.poll(async () => (await shown(page)).width, { message: name }).toBeGreaterThan(1500)
    const now = await middle()
    expect(Math.abs(now[0] - was[0]), name).toBeLessThan(0.02)
    expect(Math.abs(now[1] - was[1]), name).toBeLessThan(0.02)
  }
  await zoom(page).getByRole('button', { name: 'Fit' }).click()
  await tool(page, 'img2img')
  await expect(level(page)).toHaveText(fitted)
})

test('the wheel zooms about the pointer, Space and the middle button move the picture without a stroke', async ({ page, request }) => {
  await opened(page, request, 650002, 'Inpaint')
  const box = (await canvas(page).boundingBox())!
  const [px, py] = [box.x + box.width / 2 + 90, box.y + box.height / 2 - 120]
  await page.mouse.move(px, py)
  const before = await shown(page)
  const under = [(px - before.x) / before.width, (py - before.y) / before.height]
  await page.mouse.wheel(0, -600)
  await expect.poll(async () => (await shown(page)).width).toBeGreaterThan(before.width * 1.5)
  const after = await shown(page)
  expect((px - after.x) / after.width).toBeCloseTo(under[0], 2)
  expect((py - after.y) / after.height).toBeCloseTo(under[1], 2)

  const strokes = canvas(page).locator('svg polyline, svg circle[r]:not([stroke])')
  const drag = async (button: 'left' | 'middle') => {
    const from = await shown(page)
    await page.mouse.move(px, py)
    await page.mouse.down({ button })
    await page.mouse.move(px - 80, py + 50, { steps: 4 })
    await page.mouse.up({ button })
    const to = await shown(page)
    return [to.x - from.x, to.y - from.y]
  }
  const byMiddle = await drag('middle')
  expect(byMiddle[0]).toBeCloseTo(-80, 0)
  expect(byMiddle[1]).toBeCloseTo(50, 0)
  await page.keyboard.down('Space')
  const bySpace = await drag('left')
  await page.keyboard.up('Space')
  expect(bySpace[0]).toBeCloseTo(-80, 0)
  await expect(strokes).toHaveCount(0)
  await expect(top(page, 'Undo')).toBeDisabled()
  // Without them the same drag paints, and the picture stays.
  const byLeft = await drag('left')
  expect(byLeft[0]).toBeCloseTo(0, 0)
  await expect(canvas(page).locator('svg polyline')).toHaveCount(1)

  // The zoom stops at its ends.
  for (let turn = 0; turn < 12; turn++) await page.mouse.wheel(0, -1500)
  await expect(level(page)).toHaveText('1600%')
  for (let turn = 0; turn < 20; turn++) await page.mouse.wheel(0, 1500)
  await expect(level(page)).toHaveText('5%')
})

test('the canvas over the full window, and Esc back to the tool, not out of it', async ({ page, request }) => {
  await opened(page, request, 650003, 'Colorize')
  const small = (await canvas(page).boundingBox())!
  await page.getByRole('button', { name: 'Canvas over the full window' }).click()
  await expect.poll(async () => (await canvas(page).boundingBox())!.width).toBe(1600)
  await expect(page.getByRole('button', { name: 'Leave full window (Esc)' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await canvas(page).boundingBox())!.width).toBe(small.width)
  await expect(tools(page)).toBeVisible()
})

test('undo and redo stand in every tool, greyed while there is nothing to take back', async ({ page, request }) => {
  await opened(page, request, 650004, 'Anatomy')
  for (const name of ['Anatomy', 'Text', 'Inpaint', 'Outpaint', 'img2img', 'Change', 'Relight', 'Adjust', 'Crop', 'Pixel art', 'Motion', 'Puppet warp']) {
    await tool(page, name)
    await expect(top(page, 'Undo'), name).toBeDisabled()
    await expect(top(page, 'Redo'), name).toBeDisabled()
  }
  // Nothing done yet: nothing to keep.
  for (const name of ['Anatomy', 'Text', 'Inpaint', 'Outpaint', 'img2img', 'Change', 'Relight', 'Adjust', 'Crop']) {
    await tool(page, name)
    await expect(keep(page), name).toBeDisabled()
  }

  // Inpaint: strokes, a step each however quickly drawn; Clear is a step too.
  await tool(page, 'Inpaint')
  const box = await shown(page)
  const lines = canvas(page).locator('svg polyline')
  for (const y of [200, 300]) {
    await page.mouse.move(box.x + 100, box.y + y)
    await page.mouse.down()
    await page.mouse.move(box.x + 200, box.y + y, { steps: 3 })
    await page.mouse.up()
  }
  await expect(lines).toHaveCount(2)
  await page.keyboard.press('Control+z')
  await expect(lines).toHaveCount(1)
  await expect(top(page, 'Redo')).toBeEnabled()
  await page.keyboard.press('Control+y')
  await expect(lines).toHaveCount(2)
  await page.locator('aside').getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(lines).toHaveCount(0)
  await top(page, 'Undo').click()
  await expect(lines).toHaveCount(2)
  await top(page, 'Undo').click()
  await top(page, 'Undo').click()
  await expect(lines).toHaveCount(0)
  await expect(top(page, 'Undo')).toBeDisabled()
  // A new stroke ends the way forward.
  await page.mouse.move(box.x + 100, box.y + 250)
  await page.mouse.down()
  await page.mouse.move(box.x + 200, box.y + 250, { steps: 3 })
  await page.mouse.up()
  await expect(top(page, 'Redo')).toBeDisabled()
  // The strokes taken back before it do not come after it either.
  await top(page, 'Undo').click()
  await expect(lines).toHaveCount(0)
  await top(page, 'Redo').click()
  await expect(lines).toHaveCount(1)
  await expect(top(page, 'Redo')).toBeDisabled()

  // Pixel art: its settings.
  await tool(page, 'Pixel art')
  const greys = page.locator('aside').getByRole('radio', { name: 'Greys' })
  await greys.click()
  await expect(greys).toHaveAttribute('aria-checked', 'true')
  await top(page, 'Undo').click()
  await expect(greys).toHaveAttribute('aria-checked', 'false')
  await top(page, 'Redo').click()
  await expect(greys).toHaveAttribute('aria-checked', 'true')
})

test('a result beside the original: held, side by side, a slider, the same in the next tool', async ({ page, request }) => {
  await opened(page, request, 650005, 'img2img')
  const original = compare(page).getByRole('button', { name: /^Original/ })
  await expect(original).toBeDisabled()
  await expect(compare(page).getByRole('radio')).toHaveCount(0)

  await tool(page, 'Pixel art')
  const result = canvas(page).getByAltText('The picture as pixel art')
  const before = canvas(page).getByAltText('The picture as it was')
  await expect(result).toBeVisible()
  await expect(compare(page).getByRole('radio')).toHaveText(['Result', 'Side by side', 'Slider'])
  // Held by the key and by the button; the scale stays.
  const scale = await level(page).textContent()
  await page.locator('body').press('\\', { delay: 0 })
  await page.keyboard.down('\\')
  await expect(before).toBeVisible()
  await expect(result).toHaveCount(0)
  await expect(level(page)).toHaveText(scale!)
  await page.keyboard.up('\\')
  await expect(result).toBeVisible()
  await original.hover()
  await page.mouse.down()
  await expect(before).toBeVisible()
  await page.mouse.up()
  await expect(result).toBeVisible()

  // Side by side: each has half of the canvas, both whole, and they move together.
  await compare(page).getByRole('radio', { name: 'Side by side' }).click()
  await expect(original).toBeDisabled()
  // The key does nothing here: the original is on show already.
  await page.keyboard.down('\\')
  await page.waitForTimeout(300)
  await expect(result).toBeVisible()
  await page.keyboard.up('\\')
  const room = (await canvas(page).boundingBox())!
  const [left, right] = [(await before.boundingBox())!, (await result.boundingBox())!]
  expect(left.x + left.width).toBeLessThanOrEqual(room.x + room.width / 2)
  expect(right.x).toBeGreaterThanOrEqual(room.x + room.width / 2)
  expect(left.y).toBeCloseTo(right.y, 0)
  await page.mouse.move(right.x + 40, right.y + 40)
  await page.mouse.wheel(0, -500)
  await expect.poll(async () => (await result.boundingBox())!.width).toBeGreaterThan(right.width * 1.5)
  const zoomed = [(await before.boundingBox())!, (await result.boundingBox())!]
  // The point under the pointer stays in the half it is in.
  expect((right.x + 40 - zoomed[1].x) / zoomed[1].width).toBeCloseTo(40 / right.width, 2)
  expect(zoomed[0].x - room.x).toBeCloseTo(zoomed[1].x - room.x - room.width / 2, 0)
  await zoom(page).getByRole('button', { name: 'Fit' }).click()

  // The slider: by the pointer and by the keys, never past its ends.
  await compare(page).getByRole('radio', { name: 'Slider' }).click()
  const line = canvas(page).getByRole('slider', { name: 'Where the original ends' })
  await expect(line).toHaveAttribute('aria-valuenow', '50')
  const at = (await before.boundingBox())!
  await line.hover()
  await page.mouse.down()
  await page.mouse.move(at.x + at.width * 0.25, at.y + 200, { steps: 5 })
  await page.mouse.up()
  await expect(line).toHaveAttribute('aria-valuenow', '25')
  await line.focus()
  await page.keyboard.press('Shift+ArrowRight')
  await expect(line).toHaveAttribute('aria-valuenow', '35')
  for (let step = 0; step < 6; step++) await page.keyboard.press('Shift+ArrowLeft')
  await expect(line).toHaveAttribute('aria-valuenow', '2')

  // Chosen once for every tool, and kept for the next opening of the page.
  await tool(page, 'Adjust')
  await expect(compare(page).getByRole('radio', { name: 'Slider' })).toHaveAttribute('aria-checked', 'true')
  await page.locator('body').press('s')
  await expect(compare(page).getByRole('radio', { name: 'Result', exact: true })).toHaveAttribute('aria-checked', 'true')
  await page.locator('body').press('s')
  await page.reload()
  await tool(page, 'Pixel art')
  await expect(line).toHaveAttribute('aria-valuenow', '2')
})

test('Outpaint: the original lies at its own place on the wider result; a variant is shown without marks', async ({ page, request }) => {
  await opened(page, request, 650006, 'Outpaint', { width: 512, height: 512 })
  const side = page.locator('aside')
  await side.getByRole('spinbutton', { name: 'Left', exact: true }).fill('128')
  await side.getByRole('spinbutton', { name: 'Left', exact: true }).press('Enter')
  await expect(zoom(page)).toContainText('640 × 512')
  await expect(top(page, 'Undo')).toBeEnabled()
  await side.getByRole('button', { name: /^Outpaint to 640 × 512/ }).click()
  const strip = page.getByRole('group', { name: 'Variants made' })
  await expect(strip.getByRole('button', { name: 'Variant 1' })).toHaveAttribute('aria-pressed', 'true', { timeout: 60_000 })
  // The frame's handles are away while a variant is on show.
  await expect(canvas(page).getByRole('slider')).toHaveCount(0)
  await compare(page).getByRole('radio', { name: 'Side by side' }).click()
  const before = (await canvas(page).getByAltText('Original').boundingBox())!
  const after = (await canvas(page).getByAltText('Result').boundingBox())!
  expect(before.width / after.width).toBeCloseTo(512 / 640, 2)
  const half = (await canvas(page).boundingBox())!.width / 2
  expect((before.x - (after.x - half)) / after.width).toBeCloseTo(128 / 640, 2)
  await expect(keep(page)).toBeEnabled()
  // Back to the picture: the handles are there again; a side changed leaves the variant too.
  await strip.getByRole('button', { name: 'Picture' }).click()
  await expect(canvas(page).getByRole('slider')).toHaveCount(4)
  await expect(keep(page)).toBeDisabled()
})

test('Anatomy: the note under the picture is of the preset in hand; a mark, undone and redone; Clear all marks', async ({ page, request }) => {
  await opened(page, request, 650007, 'Anatomy')
  const aside = page.locator('aside')
  const note = page.locator('main, body').first().getByRole('note').first()
  await aside.getByRole('radio', { name: 'Limb', exact: true }).click()
  await expect(note).toContainText('through the elbow (knee)')
  await aside.getByRole('radio', { name: 'Toe', exact: true }).click()
  await expect(note).toHaveText('Drag from the base of each toe to its tip, one stroke per toe.')
  await aside.getByRole('radio', { name: 'Finger', exact: true }).click()
  await expect(note).toHaveText('Drag from the base of each finger to its tip, one stroke per finger.')
  // Under the picture, not over it.
  const room = (await canvas(page).boundingBox())!
  expect((await note.boundingBox())!.y).toBeGreaterThanOrEqual(room.y + room.height - 1)

  const clear = aside.getByRole('button', { name: 'Clear all marks' })
  await expect(clear).toBeDisabled()
  const at = await shown(page)
  await page.mouse.move(at.x + 150, at.y + 300)
  await page.mouse.down()
  await page.mouse.move(at.x + 150, at.y + 180, { steps: 6 })
  await page.mouse.up()
  await expect(clear).toBeEnabled()
  await page.keyboard.press('Control+z')
  await expect(clear).toBeDisabled()
  await top(page, 'Redo').click()
  await expect(clear).toBeEnabled()
  await clear.click()
  await expect(clear).toBeDisabled()
  await top(page, 'Undo').click()
  await expect(clear).toBeEnabled()
  // Marks alone are nothing to keep.
  await expect(keep(page)).toBeDisabled()
})
