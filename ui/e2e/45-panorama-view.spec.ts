import { expect, test } from '@playwright/test'

import { goTo, open, settled, sheets } from './helpers'

// ROADMAP 369: a 360° panorama looked round in from the large view. Only a panorama offers it;
// dragging turns the view, the wheel comes closer, Esc closes it before the large view.
test('A panorama is looked round in; other pictures do not offer it', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  for (const seamless of [true, 'across']) {
    const made = await request.post('/nyxdiffusion/sheet', {
      data: { request: { ...settings, prompt: 'a valley at dawn', count: 1, width: 1024, height: 512, seamless, cards: [], refs: [] } },
    })
    expect(made.ok()).toBe(true)
    await settled(request)
  }
  const [panorama, tile] = (await sheets(request)).slice(0, 2).map((sheet: { pictures: { id: string }[] }) => sheet.pictures[0].id)
  await open(page)
  await goTo(page, 'Pick')

  const look = page.getByRole('button', { name: 'Look round in 360°' })
  const large = page.getByRole('dialog', { name: 'Picture, large' })
  const opened = async (id: string) => {
    await page.locator(`img[src*="${id}"]`).first().dblclick()
    await expect(large).toBeVisible()
    await large.getByRole('button', { name: 'More', exact: true }).click()
  }

  // A seamless tile is not a panorama.
  await opened(tile)
  await expect(look).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)

  await opened(panorama)
  await look.click()
  const round = page.getByRole('dialog', { name: 'Look round the panorama' })
  await expect(round).toHaveAttribute('data-state', 'shown')
  await expect(round.locator('canvas')).toBeVisible()
  // The wheel comes closer: a narrower field of view, held to 30.
  const box = (await round.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -200)
  await expect(round).toHaveAttribute('data-fov', '65')
  await page.mouse.wheel(0, -2000)
  await expect(round).toHaveAttribute('data-fov', '30')
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
  // Esc ends the panorama first, then the large view.
  await page.keyboard.press('Escape')
  await expect(round).toHaveCount(0)
  await expect(large).toBeVisible()
  await large.getByRole('button', { name: 'More', exact: true }).click()
  await look.click()
  await round.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(round).toHaveCount(0)
  await expect(large).toBeVisible()
})
