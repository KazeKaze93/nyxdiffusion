import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, settled } from './helpers'

// A sheet put above the ones on show must not move the tile under the pointer: "More like
// this" on a tile of a sheet below asks for a new sheet, which stands at the top.
test('More like this keeps the tile under the pointer where it was', async ({ page, request }) => {
  await makeSheet(request, 'a quiet harbour at dawn', 4)
  await open(page)
  await goTo(page, 'Pick')
  const list = page.locator('main .scroll-thin').first()
  await list.evaluate((element) => (element.scrollTop = 0))

  const tile = page.getByRole('button', { name: /: press to pick$/ }).nth(1)
  const label = await tile.getAttribute('aria-label')
  const box = (await tile.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const seed = label!.split(':')[0]
  await page.getByRole('button', { name: `${seed}: more like this` }).click()

  // The new sheet stands above, and the tile has not moved.
  await expect(page.getByText('More like one of the pictures').or(page.getByText(`Like ${seed.toLowerCase()}`))).toHaveCount(1, { timeout: 10_000 })
  const after = (await page.getByRole('button', { name: label! }).boundingBox())!
  expect(Math.abs(after.y - box.y)).toBeLessThan(2)
  await settled(request)
  const last = (await page.getByRole('button', { name: label! }).boundingBox())!
  expect(Math.abs(last.y - box.y)).toBeLessThan(2)
  // What is under the pointer is still that tile.
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const under = (await page.evaluate(`document.elementFromPoint(${x}, ${y})?.closest('[aria-label]')?.getAttribute('aria-label') ?? ''`)) as string
  expect(under.startsWith(seed)).toBe(true)

  // The new sheet is ready and above the window: a note says so, and takes the list there.
  const note = page.getByRole('button', { name: 'New sheet above ↑' })
  await expect(note).toBeVisible()
  await note.click()
  await expect(note).toBeHidden()
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeLessThan(10)
})

