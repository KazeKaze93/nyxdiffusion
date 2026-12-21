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
  await goTo(page, 'Compose')
  await page.getByRole('button', { name: /^Reference pictures/ }).click()
  await page.getByRole('button', { name: 'dancer: press to put into the request' }).click()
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
  await expect(page.getByRole('button', { name: 'dancer, set by hand: in the request, press to remove' })).toBeVisible()
})
