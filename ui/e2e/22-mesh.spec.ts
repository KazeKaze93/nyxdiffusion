import { expect, test } from '@playwright/test'

import { current, makeSheet, open, settled, sheets } from './helpers'

// The 3D station on the fake host: a picture in work sent to it from the tray, a sheet of 3D
// models made of it, and one turned in the viewer. The fake host's models are boxes.
test.describe.configure({ mode: 'serial' })

test('a picture in work is made into 3D models and one is looked at', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.mesh.form'))
  await makeSheet(request, 'a teapot', 1)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await open(page)
  await page.locator('header').getByRole('button', { name: 'Pick', exact: true }).first().click()
  await page.locator('footer').getByRole('button', { name: /^Seed \d+/ }).filter({ has: page.locator(`img[src*="${id}"]`) }).hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Make 3D', exact: true }).click()
  await expect(current(page)).toHaveText('3D')

  const form = page.getByRole('complementary', { name: 'The 3D model to make' })
  const pictures = form.getByRole('group', { name: 'From the picture' }).getByRole('button')
  await expect(pictures.filter({ has: page.locator(`img[src*="${id}"]`) })).toHaveAttribute('aria-pressed', 'true')
  await form.getByRole('combobox', { name: 'Faces' }).click()
  await page.getByRole('option', { name: 'All of them' }).click()
  await form.getByRole('slider').focus()
  await page.keyboard.press('ArrowRight')
  await form.getByRole('button', { name: 'Make 2 3D models' }).click()
  await settled(request)
  const tiles = page.locator('[data-shape]')
  await expect(tiles).toHaveCount(2)
  await expect(tiles.first()).toContainText('12 faces')

  const { sheets: made } = await (await request.get('/nyxdiffusion/meshes')).json()
  const asked = made[0].pictures[0].params
  expect([asked.image, asked.faces]).toEqual([id, 0])

  // Opened: the .glb loaded and shown, its faces counted; wires on and off.
  await tiles.first().click()
  const viewer = page.getByRole('dialog')
  await expect(viewer.locator('[data-mesh-view]')).toHaveAttribute('data-mesh-view', 'shown', { timeout: 15_000 })
  await expect(viewer.locator('[data-mesh-view]')).toHaveAttribute('data-faces', '12')
  await expect(viewer.locator('canvas')).toBeVisible()
  const wires = viewer.getByRole('button', { name: 'Wires' })
  await wires.click()
  await expect(wires).toHaveAttribute('aria-pressed', 'true')
  await expect(viewer.getByRole('link', { name: 'Save the file' })).toHaveAttribute('href', /\/library\/[0-9a-f]+\/mesh$/)
  await expect(viewer.getByText('Made from this picture')).toBeVisible()

  // The 3D models are not on Pick's sheets.
  const ids = (await sheets(request)).flatMap((sheet) => sheet.pictures.map((picture) => picture.id))
  expect(ids).not.toContain(made[0].pictures[0].id)
})
