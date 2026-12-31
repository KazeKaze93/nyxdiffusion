import { expect, test, type Page } from '@playwright/test'

import { current, goTo, open, settled, sheets } from './helpers'

// Warp in Fix, a puppet warp with no model. The part that moves lassoed, pins put on
// it (not off it), two joined by a bone, a pin dragged and previewed (the bone keeps its length),
// Undo, two poses made into a looping film kept as a film of its own, and the pose kept as a new
// version of the tray picture with the warp in its params.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
type Sent = { cut: { how: string; points: number[][] }[]; pins: number[][]; bones: number[][]; to: number[][]; poses?: number[][][]; seconds?: number }

test('Warp: lassoed, pinned, boned, posed, filmed and kept', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a lighthouse on a rock', count: 1, width: 512, height: 512, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await page.addInitScript(() => {
    localStorage.removeItem('nyxdiffusion.warp.film')
    localStorage.removeItem('nyxdiffusion.warp.brush')
  })
  const sent: { path: string; warp: Sent }[] = []
  page.on('request', (one) => {
    if (one.url().includes('/warp/')) sent.push({ path: new URL(one.url()).pathname, warp: one.postDataJSON().warp })
  })
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Puppet warp', exact: true }).click()

  // Nothing cut out: a hint, nothing to keep, and no pins before the part.
  const keep = page.locator('header').getByRole('button', { name: 'Keep', exact: true })
  await expect(keep).toBeDisabled()
  await expect(page.getByText('Paint over the part that moves, or lasso round it. Everything else stays as it is.')).toBeVisible()
  // The steps come first in the panel; the pin tools have a "Pins" too.
  const step = (name: string) => panel(page).getByRole('radio', { name, exact: true }).first()
  await step('Pins').click()
  await expect(panel(page).getByRole('alert')).toHaveText('Paint or lasso the part that moves first.')
  await expect(step('Part')).toHaveAttribute('aria-checked', 'true')

  // The middle of the picture lassoed.
  await panel(page).getByRole('radio', { name: 'Lasso' }).click()
  const canvas = page.getByRole('application', { name: 'Paint the part that moves' })
  const box = (await canvas.boundingBox())!
  const to = (x: number, y: number) => page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 4 })
  await to(0.3, 0.3)
  await page.mouse.down()
  await to(0.7, 0.3)
  await to(0.7, 0.7)
  await to(0.3, 0.7)
  await to(0.3, 0.32)
  await page.mouse.up()
  await expect(canvas.locator('mask polygon')).toHaveCount(1)
  await expect(keep).toBeDisabled()

  // Pins: one off the part is refused; two on it, then joined by a bone.
  await step('Pins').click()
  const pins = page.getByRole('application', { name: 'Put pins on the part' })
  await page.mouse.click(box.x + box.width * 0.1, box.y + box.height * 0.1)
  await expect(panel(page).getByRole('alert')).toHaveText('Put every pin on the part that moves.')
  await expect(pins.locator('[data-pin]')).toHaveCount(0)
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5)
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5)
  await expect(pins.locator('[data-pin]')).toHaveCount(2)
  await expect(panel(page)).toContainText('2 pins, 0 bones')
  // Undone and done again from the keyboard.
  await page.keyboard.press('Control+z')
  await expect(pins.locator('[data-pin]')).toHaveCount(1)
  await page.keyboard.press('Control+y')
  await expect(pins.locator('[data-pin]')).toHaveCount(2)
  await panel(page).getByRole('radio', { name: 'Bones' }).click()
  // Another hint, or none, does not move the picture.
  expect(await pins.boundingBox()).toEqual(box)
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5)
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5)
  await expect(pins.locator('[data-bone]')).toHaveCount(1)
  await expect(panel(page)).toContainText('2 pins, 1 bones')

  // Posed: the right pin dragged down turns the bone round the left one, its length kept.
  await step('Pose').click()
  await expect(page.getByText('Drag the pins to where they go.')).toBeVisible()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.65, { steps: 6 })
  await page.mouse.up()
  const warped = page.getByRole('img', { name: 'The picture warped' })
  await expect(warped).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  const last = sent.filter((one) => one.path.endsWith('/warp/preview')).pop()!.warp
  expect(last.bones).toEqual([[0, 1]])
  expect(last.cut[0].how).toBe('lasso')
  expect(last.cut[0].points.length).toBeGreaterThanOrEqual(4)
  const length = (a: number[], b: number[]) => Math.hypot((a[0] - b[0]) * 512, (a[1] - b[1]) * 512)
  expect(Math.abs(length(last.to[0], last.to[1]) - length(last.pins[0], last.pins[1]))).toBeLessThan(1.5)
  expect(last.to[1][1]).toBeGreaterThan(last.pins[1][1] + 0.05)
  await expect(keep).toBeEnabled()

  // Two poses: this one, and the pins back where they were; a film of 2 seconds through them.
  await panel(page).getByRole('button', { name: 'Add this pose' }).click()
  await panel(page).getByRole('button', { name: 'Back to where the pins were' }).click()
  await expect(keep).toBeDisabled()
  await panel(page).getByRole('button', { name: 'Add this pose' }).click()
  await expect(panel(page).getByRole('button', { name: /^Pose \d$/ })).toHaveCount(2)
  await panel(page).getByRole('slider').focus()
  await page.keyboard.press('Home')
  await expect(panel(page)).toContainText('2 s')
  await panel(page).getByRole('button', { name: 'Play video' }).click()
  await expect(page.locator('video[aria-label="Pose video"]')).toHaveAttribute('src', /^blob:/, { timeout: 120_000 })
  await panel(page).getByRole('button', { name: 'Back to the pins' }).click()
  await panel(page).getByRole('button', { name: 'Keep video' }).click()
  await expect(page.getByText('Kept as a video in Video.', { exact: true })).toBeVisible({ timeout: 120_000 })
  const { sheets: films } = await (await request.get('/nyxdiffusion/videos')).json()
  const film = films[0].pictures[0]
  expect(film.params.warp_loop.poses).toHaveLength(2)
  expect(film.params.warp_loop.seconds).toBe(2)
  expect(film.video).toEqual({ frames: 48, fps: 24, seconds: 2, sound: null })

  // The first pose set again and kept: a new version of the tray picture, the warp in it.
  await panel(page).getByRole('button', { name: 'Pose 1', exact: true }).click()
  await expect(keep).toBeEnabled()
  await keep.click()
  await expect(page.getByText('Kept.', { exact: true })).toBeVisible({ timeout: 60_000 })
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const entry = tray.find((one: { id: string }) => one.id === picture.id)
  expect(entry.final).toBeTruthy()
  const kept = sent.filter((one) => one.path.endsWith('/warp/keep')).pop()!.warp
  // The pose kept as the first of the film (the film's params keep 4 decimals).
  expect(kept.to.map((point) => point.map((v) => Math.round(v * 1e4) / 1e4))).toEqual(film.params.warp_loop.poses[0])

  // In the Video station: said to be made by Warp, with no Finish and no loop to make.
  await goTo(page, 'Video')
  await expect(page.getByText('Made from a still by Puppet warp, a tool of Fix')).toBeVisible()
  await page.locator('[data-film]').first().click()
  await expect(page.getByRole('complementary', { name: 'Chosen video' }).getByRole('button', { name: 'Regenerate with all steps', exact: true })).toHaveCount(0)
})
