import { expect, test } from '@playwright/test'

import { depthOf, inSpace, POSES, seen, VIEWS } from '../src/lib/poses'
import { goTo, open } from './helpers'

// Ready poses (lib/poses.ts, PoseShelf): figures of bones turned to any side, kept as a skeleton or a map of depth.

test('[POSE-001] every pose is whole in the frame from every side, and the head hides what is behind it', () => {
  for (const pose of POSES)
    for (const { turn, above } of [...VIEWS, { turn: -135, above: -60 }, { turn: 70, above: 85 }])
      for (const [width, height] of [[832, 1216], [1536, 640]]) {
        const { figure, rounds } = seen(pose, { turn, above }, width, height)
        const where = `${pose.key} ${turn} ${above}`
        expect(figure.body, where).toHaveLength(18)
        for (const point of figure.body) if (point) expect(point.every((one) => one > 0 && one < 1), where).toBe(true)
        for (const one of rounds) expect(Math.min(one.x1 - one.r1, one.y1 - one.r1, width - one.x2 - one.r2, height - one.y2 - one.r2), where).toBeGreaterThan(0)
      }
  const standing = POSES[0]
  const missing = (turn: number) => seen(standing, { turn, above: 0 }, 832, 1216).figure.body.flatMap((point, number) => (point ? [] : [number]))
  expect(missing(0)).toEqual([])
  expect(missing(180)).toEqual([0, 14, 15]) // from behind: no nose, no eyes
  expect(missing(90)).toEqual([15, 17]) // facing the picture's right, its left side is the far one
  // Its right arm is at the left of a picture of its front, and at the right of one of its back.
  const hand = (turn: number, mirror = false) => seen(POSES.find((one) => one.key === 'waving')!, { turn, above: 0, mirror }, 832, 1216).figure.body
  expect(hand(0)[4]![0]).toBeLessThan(0.5)
  expect(hand(180)[4]![0]).toBeGreaterThan(0.5)
  // Mirrored it is the left one that waves: up, and at the right.
  expect(hand(0, true)[7]![1]).toBeLessThan(hand(0, true)[1]![1])
  expect(hand(0, true)[7]![0]).toBeGreaterThan(0.5)
})

test('[POSE-002] the bones keep their lengths, and the map of depth is lightest where the body is nearest', () => {
  const length = (joints: number[][], a: number, b: number) => Math.hypot(...[0, 1, 2].map((axis) => joints[a][axis] - joints[b][axis]))
  for (const pose of POSES) {
    const { joints } = inSpace(pose)
    for (const [a, b, size] of [[2, 3, 0.29], [6, 7, 0.25], [8, 9, 0.42], [12, 13, 0.42]]) expect(length(joints, a, b), pose.key).toBeCloseTo(size, 5)
  }
  const [width, height] = [208, 304]
  const kick = seen(POSES.find((one) => one.key === 'reaching')!, { turn: 0, above: 0 }, width, height)
  const map = depthOf(kick, width, height)
  const at = (point: [number, number]) => map[Math.round(point[1] * height) * width + Math.round(point[0] * width)]
  expect(map[0]).toBe(0)
  expect(Math.max(...map)).toBe(255)
  expect(at(kick.figure.body[4] as [number, number])).toBeGreaterThan(at(kick.figure.body[7] as [number, number]) + 40)
})

test('[POSE-003] a ready pose is turned, kept as a skeleton, and put into a ControlNet as a map of depth that is not read again', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'Ready poses' }).click()
  const dialog = page.getByRole('dialog', { name: 'Ready poses' })
  await expect(dialog.getByText('Running', { exact: true })).toBeInViewport({ ratio: 1 })
  await dialog.getByRole('button', { name: 'Running', exact: true }).click()
  await dialog.getByRole('button', { name: 'From the side' }).click()
  await expect(dialog.getByRole('img', { name: 'Running: Skeleton' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Use this pose' }).click()
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: 'Running, from the side: press to use it' }).click()
  await expect(page.getByRole('button', { name: 'Edit the pose' })).toBeVisible()

  await page.getByRole('button', { name: 'Add a ControlNet' }).click()
  await page.getByRole('button', { name: 'Ready poses' }).click()
  await dialog.getByRole('radio', { name: 'Map of depth' }).click()
  await dialog.getByRole('button', { name: 'Kneeling', exact: true }).click()
  await dialog.getByRole('slider', { name: 'Turn' }).focus()
  await page.keyboard.press('ArrowRight')
  await dialog.getByRole('button', { name: 'Use this pose' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button', { name: 'Open ControlNet 1: Depth' })).toBeVisible()
  // What is sent: the depth as it is, with nothing read from it.
  await page.getByLabel('Prompt', { exact: true }).first().fill('a lighthouse keeper')
  const asked = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/sheet') && one.method() === 'POST')
  await page.getByRole('button', { name: /^Generate/ }).last().click()
  expect((await asked).postDataJSON().request.controls).toMatchObject([{ type: 'depth', preprocessor: 'none' }])
})
