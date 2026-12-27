import { expect, test } from '@playwright/test'

import { goTo, open } from './helpers'

// A Pose reference's pose set by hand. The fake host reads no pose, so the figures are set from nothing.
const CARD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=',
  'base64',
)

test('a pose set by hand: a figure added, a joint dragged, a figure mirrored, kept as a new card', async ({ page, request }) => {
  expect((await request.post('/nyxdiffusion/references/add?name=dancer.png', { data: CARD })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'dancer: press to use it' }).click()
  await page.getByRole('button', { name: 'Set the pose by hand' }).click()

  const dialog = page.getByRole('dialog', { name: 'Set the pose by hand' })
  await expect(dialog).toContainText('The test engine cannot read poses.')
  await expect(dialog.getByRole('button', { name: 'Keep this pose' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Add a figure' }).click()
  const joints = dialog.locator('circle[data-joint]')
  await expect(joints).toHaveCount(18)

  // The left wrist dragged down and to the right.
  const wrist = dialog.locator('[data-figure="0"] circle[data-joint="7"]')
  const before = Number(await wrist.getAttribute('cx'))
  const box = (await wrist.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 60, box.y + 40, { steps: 4 })
  await page.mouse.up()
  expect(Number(await wrist.getAttribute('cx'))).toBeGreaterThan(before)

  // A double-click hides a joint, and the figure's button brings it back.
  await dialog.locator('[data-figure="0"] circle[data-joint="16"]').dblclick()
  await expect(joints).toHaveCount(17)
  await dialog.getByRole('button', { name: 'Show its 1 hidden joint' }).click()
  await expect(joints).toHaveCount(18)

  await dialog.getByRole('button', { name: 'Add a figure' }).click()
  await expect(joints).toHaveCount(36)
  await expect(dialog.getByRole('button', { name: 'Mirror figure 2' })).toBeVisible()

  // The first figure mirrored: the wrist dragged to the right is now its right wrist, on the left.
  await dialog.getByRole('button', { name: '1', exact: true }).click()
  const dragged = Number(await wrist.getAttribute('cx'))
  const rightWrist = dialog.locator('[data-figure="0"] circle[data-joint="4"]')
  const right = Number(await rightWrist.getAttribute('cx'))
  await dialog.getByRole('button', { name: 'Mirror figure 1' }).click()
  expect(Number(await rightWrist.getAttribute('cx'))).toBeLessThan(right)
  expect(Number(await wrist.getAttribute('cx'))).toBeLessThan(dragged)
  await dialog.getByRole('button', { name: 'Undo' }).click()
  expect(Number(await rightWrist.getAttribute('cx'))).toBeCloseTo(right, 0)
  expect(Number(await wrist.getAttribute('cx'))).toBeCloseTo(dragged, 0)

  await dialog.getByRole('button', { name: 'Keep this pose' }).click()
  await expect(dialog).toBeHidden()
  // The new card is in the request in the old one's place, and the old one is kept.
  await expect(page.getByRole('button', { name: 'Edit the pose' })).toBeVisible()
  const cards = (await (await request.get('/nyxdiffusion/references')).json()).cards as { name: string; pose?: { figures: unknown[] } }[]
  const made = cards.find((card) => card.name === 'dancer, set by hand')
  expect(made?.pose?.figures).toHaveLength(2)
  expect(cards.some((card) => card.name === 'dancer' && !card.pose)).toBe(true)
  await expect(page.getByRole('button', { name: 'dancer, set by hand: in use, press to remove' })).toBeVisible()
})

test('[UI-095] Cancel while a pose is being kept leaves the reference as it was', async ({ page, request }) => {
  expect((await request.post('/nyxdiffusion/references/add?name=singer.png', { data: CARD })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'singer: press to use it' }).click()
  let answer = () => {}
  const held = new Promise<void>((go) => (answer = go))
  await page.route('**/nyxdiffusion/pose/save', async (route) => {
    await held
    await route.continue()
  })

  await page.getByRole('button', { name: 'Set the pose by hand' }).click()
  const dialog = page.getByRole('dialog', { name: 'Set the pose by hand' })
  await dialog.getByRole('button', { name: 'Add a figure' }).click()
  await dialog.getByRole('button', { name: 'Keep this pose' }).click()
  await expect(dialog.getByRole('button', { name: 'Keeping…' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  const kept = page.waitForResponse('**/nyxdiffusion/pose/save')
  answer()
  await kept
  // The pose stands among the images, and the one in use is the one there was.
  await expect(page.getByRole('button', { name: 'singer, set by hand: press to use it' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'singer: in use, press to remove' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Set the pose by hand' })).toBeVisible()

  // The same of a ready pose: none is put into use.
  await page.unroute('**/nyxdiffusion/pose/save')
  let late = () => {}
  const waits = new Promise<void>((go) => (late = go))
  await page.route('**/nyxdiffusion/pose/save', async (route) => {
    await waits
    await route.continue()
  })
  const used = page.getByRole('button', { name: /: in use, press to remove$/ })
  await expect(used).toHaveCount(1)
  await page.getByRole('button', { name: /^Ready poses/ }).click()
  const shelf = page.getByRole('dialog', { name: 'Ready poses' })
  await shelf.getByRole('button', { name: 'Use this pose' }).click()
  await shelf.getByRole('button', { name: 'Cancel' }).click()
  await expect(shelf).toBeHidden()
  const second = page.waitForResponse('**/nyxdiffusion/pose/save')
  late()
  await second
  await page.waitForTimeout(300)
  await expect(used).toHaveCount(1)
})
