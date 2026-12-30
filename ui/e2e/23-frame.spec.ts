import { expect, test, type Page } from '@playwright/test'

import { current, open, settled, sheets } from './helpers'

// Frame in Fix. Turns and flips, a crop of a shape, straightening, the
// crop's handles, a crop fitted to the subject (the fake host has no detector: saliency), Undo,
// and Keep making a new version at the size shown.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const sized = (page: Page) => panel(page).locator('[data-frame-size]')

test('Frame: turned, cropped to a shape, straightened, fitted, undone and kept', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a lighthouse on a rock', count: 1, width: 512, height: 768, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Crop', exact: true }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '512 × 768')
  const keep = page.locator('header').getByRole('button', { name: 'Keep', exact: true })
  await expect(keep).toBeDisabled()

  // Turned, the sides swap; mirrored, they stay.
  await panel(page).getByRole('button', { name: 'Rotate right' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '768 × 512')
  await panel(page).getByRole('button', { name: 'Flip horizontally' }).click()
  await expect(panel(page).getByRole('button', { name: 'Flip horizontally' })).toHaveAttribute('aria-pressed', 'true')
  await expect(keep).toBeEnabled()

  // A square crop, and the shape kept while a corner is dragged.
  await panel(page).getByRole('radio', { name: '1:1' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '512 × 512')
  const corner = page.locator('[data-handle="se"]')
  const at = (await corner.boundingBox())!
  await page.mouse.move(at.x + 6, at.y + 6)
  await page.mouse.down()
  await page.mouse.move(at.x - 60, at.y + 6, { steps: 4 })
  await page.mouse.up()
  const [width, height] = ((await sized(page).getAttribute('data-frame-size')) ?? '').split(' × ').map(Number)
  expect(width).toBe(height)
  expect(width).toBeLessThan(512)

  // A shape turned: 4:5 becomes 5:4.
  await panel(page).getByRole('radio', { name: '4:5' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '410 × 512')
  await panel(page).getByRole('button', { name: 'Swap width and height' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '640 × 512')

  // Straightened: the picture under the crop grows smaller, the crop keeps its shape.
  const slider = panel(page).getByRole('slider')
  await slider.focus()
  for (let step = 0; step < 50; step++) await page.keyboard.press('ArrowRight')
  await expect(panel(page)).toContainText('+5.0°')
  const [w5, h5] = ((await sized(page).getAttribute('data-frame-size')) ?? '').split(' × ').map(Number)
  expect(w5).toBeLessThan(640)
  expect(Math.abs(w5 / h5 - 1.25)).toBeLessThan(0.01)
  await panel(page).getByRole('button', { name: 'Back to level' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '640 × 512')

  // Fitted to the subject: no detector here, so on what stands out.
  await panel(page).getByRole('button', { name: 'Fit the subject' }).click()
  await expect(panel(page).getByRole('status')).toHaveText('No detector found a figure: framed on what stands out.')
  await expect(sized(page)).toHaveAttribute('data-frame-size', '640 × 512')

  // Undo goes back a step at a time: the fit, Back to level, then each press of the slider's key.
  const undo = page.locator('header').getByRole('button', { name: 'Undo', exact: true })
  const redo = page.locator('header').getByRole('button', { name: 'Redo', exact: true })
  await undo.click()
  await expect(panel(page).getByRole('status')).toHaveCount(0)
  await undo.click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', `${w5} × ${h5}`)
  await expect(panel(page)).toContainText('+5.0°')
  await undo.click()
  await expect(panel(page)).toContainText('+4.9°')
  await redo.click()
  await redo.click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '640 × 512')
  // A click on the crop that does not move it is no step: Undo still takes back the straightening.
  await page.locator('[aria-label="The crop"]').click()
  await undo.click()
  await expect(panel(page)).toContainText('+5.0°')
  await redo.click()

  // Kept: a new version at that size, made by Frame.
  await panel(page).getByRole('radio', { name: 'Free' }).click()
  await panel(page).getByRole('radio', { name: '1:1' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '512 × 512')
  await keep.click()
  await expect(page.getByText('Kept.', { exact: true })).toBeVisible()
  const { versions } = await (await request.get(`/nyxdiffusion/picture/versions?id=${picture.id}`)).json()
  const made = versions[versions.length - 1]
  expect([made.made, made.tool, made.width, made.height]).toEqual(['fixed', 'frame', 512, 512])
})

test('Frame: the size the page shows is the size kept, straightened and cropped', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a red kite over a field', count: 1, width: 832, height: 640, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Crop', exact: true }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '832 × 640')
  const slider = panel(page).getByRole('slider')
  await slider.focus()
  for (let step = 0; step < 73; step++) await page.keyboard.press('ArrowLeft')
  await expect(panel(page)).toContainText('-7.3°')
  await panel(page).getByRole('radio', { name: '2:3' }).click()
  await panel(page).getByRole('button', { name: 'Rotate left' }).click()
  // A drag of the slider is one step for Undo, however far it goes.
  const thumb = (await panel(page).getByRole('slider').boundingBox())!
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2)
  await page.mouse.down()
  for (const dx of [20, 40, 60]) await page.mouse.move(thumb.x + thumb.width / 2 + dx, thumb.y + thumb.height / 2)
  await page.mouse.up()
  await expect(panel(page)).not.toContainText('-7.3°')
  await page.locator('header').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(panel(page)).toContainText('-7.3°')
  const shown = ((await sized(page).getAttribute('data-frame-size')) ?? '')
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  await expect(page.getByText('Kept.', { exact: true })).toBeVisible()
  const { versions } = await (await request.get(`/nyxdiffusion/picture/versions?id=${picture.id}`)).json()
  const made = versions[versions.length - 1]
  expect(`${made.width} × ${made.height}`).toBe(shown)
  // The page's own count of the turned, straightened picture under a 2:3 crop.
  const [w, h] = shown.split(' × ').map(Number)
  expect(Math.abs(w / h - 2 / 3)).toBeLessThan(0.01)
})
