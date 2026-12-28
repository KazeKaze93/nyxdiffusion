import { expect, test } from '@playwright/test'

import { makeSheet, open, settled, sheets } from './helpers'

test('[UI-119] a double click on a picture of the tray opens it large, and its second click presses nothing there', async ({ page, request }) => {
  await makeSheet(request, 'a lamp on a quay', 1)
  await settled(request)
  const { id } = (await sheets(request))[0].pictures[0]
  const state = async () => {
    const { tray } = await (await request.get('/nyxdiffusion/library')).json()
    return tray.find((one: { id: string }) => one.id === id)
  }
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  const asked: string[] = []
  page.on('request', (one) => one.method() === 'POST' && /\/(mark|sheet)$/.test(one.url()) && asked.push(one.url()))
  await open(page)
  const thumb = page.locator('footer button, [data-tray] button').filter({ has: page.locator(`img[src*="${id}"]`) }).first()
  const viewer = page.getByRole('dialog', { name: 'Picture, large' })
  const bar = viewer.locator('[data-bar]')
  await thumb.dblclick()
  await expect(viewer).toBeVisible()
  // Wherever the second click lands in the bar: on each of its buttons.
  const names = await bar.getByRole('button').count()
  expect(names).toBeGreaterThan(6)
  for (let at = 0; at < names; at++) {
    const box = (await bar.getByRole('button').nth(at).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down({ clickCount: 2 })
    await page.mouse.up({ clickCount: 2 })
    await expect(viewer).toBeVisible()
  }
  await expect(viewer.getByRole('menu')).toHaveCount(0)
  expect(asked).toEqual([])
  expect((await state()).picked).toBe(true)
  // A press of its own works at once, and so do quick ones after it.
  await bar.getByRole('button', { name: /^Picked/ }).click()
  await expect(bar.getByRole('button', { name: /^Pick/ })).toHaveAttribute('aria-pressed', 'false')
  await bar.getByRole('button', { name: /^Pick/ }).click()
  await expect.poll(async () => (await state())?.picked).toBe(true)
  await bar.getByRole('button', { name: /^Pick/ }).dblclick()
  await expect.poll(() => asked.length).toBe(4)
  // The next opening is guarded anew, and the keys are not.
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await thumb.dblclick()
  await expect(viewer).toBeVisible()
  await bar.getByRole('button', { name: /^Close/ }).press('Enter')
  await expect(viewer).toHaveCount(0)
  expect(asked).toHaveLength(4)
})
