import { expect, test, type Page } from '@playwright/test'

import { current, open, settled, sheets } from './helpers'

// Extend in Fix. A 896 x 1152 picture: each side up to 448 in one go.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const field = (page: Page, name: string) => panel(page).getByRole('spinbutton', { name, exact: true })

async function openExtend(page: Page) {
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('button', { name: 'Outpaint', exact: true }).first().click()
  await expect(panel(page).getByText('What the whole frame should show')).toBeVisible()
}

test('Extend: sides by shape, by typing and by dragging, and what is sent', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a meadow with a lone tree', count: 1, width: 896, height: 1152, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  // Fix opens on this picture (the tray holds the pictures of the files before this one too).
  await page.addInitScript(
    `window.localStorage.removeItem('nyxdiffusion.extend'); sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`,
  )
  await openExtend(page)

  // 1. All sides at 0, the size under the frame, the button disabled.
  await expect(panel(page).locator('[data-outpaint-size]')).toHaveText('896 × 1152')
  const main = panel(page).getByRole('button', { name: /^Outpaint/ })
  await expect(main).toBeDisabled()
  await expect(panel(page)).toContainText('Extend a side first: drag an edge or pick a shape.')

  // 5. 3:2 sets 416 left and right; 7. 16:9 and 21:9 are blocked, the line names 16:9 and 576.
  await panel(page).getByRole('button', { name: '3:2', exact: true }).click()
  await expect(field(page, 'Left')).toHaveValue('416')
  await expect(field(page, 'Right')).toHaveValue('416')
  await expect(field(page, 'Top')).toHaveValue('0')
  await expect(panel(page).getByRole('button', { name: '3:2', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(main).toHaveText('Outpaint to 1728 × 1152 · 1 variant')
  await expect(panel(page).getByRole('button', { name: '16:9', exact: true })).toBeDisabled()
  await expect(panel(page).getByRole('button', { name: '21:9', exact: true })).toBeDisabled()
  await expect(panel(page).getByRole('button', { name: '16:9', exact: true })).toHaveAttribute('title', '16:9 needs 576 px on each side; one pass takes 448 at most. Extend once, then again.')
  // 10. Two sides: the note.
  await expect(panel(page)).toContainText('two sides take about twice as long as one')

  // 6. A typed value drops the mark; 4. typing rounds to 8, 3. and clamps to 448.
  await field(page, 'Left').fill('13')
  await field(page, 'Left').press('Enter')
  await expect(field(page, 'Left')).toHaveValue('16')
  await expect(panel(page).getByRole('button', { name: '3:2', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await field(page, 'Right').fill('500')
  await field(page, 'Right').press('Enter')
  await expect(field(page, 'Right')).toHaveValue('448')

  // 8. 9:16 sets top and bottom 224.
  await panel(page).getByRole('button', { name: '9:16', exact: true }).click()
  await expect(field(page, 'Top')).toHaveValue('224')
  await expect(field(page, 'Bottom')).toHaveValue('224')
  await expect(field(page, 'Left')).toHaveValue('0')
  await expect(panel(page)).toContainText('two sides take about')

  // 15. Reset the sides.
  await panel(page).getByRole('button', { name: 'Reset the sides' }).click()
  await expect(field(page, 'Top')).toHaveValue('0')
  await expect(panel(page).getByRole('button', { name: 'Reset the sides' })).toBeDisabled()

  // 2, 3. Drag the right edge out: Right follows, stops at 448 with "most".
  const handle = page.getByRole('slider', { name: 'The right side' })
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2)
  const partway = Number(await field(page, 'Right').inputValue())
  expect(partway).toBeGreaterThan(0)
  expect(partway % 8).toBe(0)
  await page.mouse.move(box.x + box.width / 2 + 900, box.y + box.height / 2)
  await page.mouse.up()
  await expect(field(page, 'Right')).toHaveValue('448')
  await expect(page.getByText('+448 px · most')).toBeVisible()
  await expect(panel(page)).not.toContainText('sides take about') // one side: no note

  // 11. Words go as typed; 14. the strip at the press, the variants larger.
  await panel(page).getByLabel('What the whole frame should show').fill('a wide meadow, hills on the right')
  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/fix/extend'))
  await panel(page).getByRole('button', { name: /^Outpaint to 1344 × 1152/ }).click()
  const body = (await sent).postDataJSON() as { sides: Record<string, number>; prompt: string; strength: number; count: number; inpaint?: boolean }
  expect(body.sides).toEqual({ left: 0, right: 448, top: 0, bottom: 0 })
  expect(body.prompt).toBe('a wide meadow, hills on the right')
  expect(body.strength).toBe(1)
  expect(body.count).toBe(1)
  expect(body.inpaint).toBeUndefined()
  await expect(page.getByRole('button', { name: /^Original/ })).toBeVisible()
  await settled(request)
  // `\` held shows the picture as it was, as the button does; let go, the variant again. Not while typing.
  const pictures = () => page.evaluate("Array.from(document.querySelectorAll('img')).map((image) => image.getAttribute('src')).filter((src) => src && src.endsWith('/full')).join(' ')")
  // The first variant is shown once it is in: a picture other than the one opened.
  await expect.poll(pictures).toMatch(/\/full$/)
  await expect.poll(pictures).not.toContain(picture.id)
  const variant = await pictures()
  await page.keyboard.down('\\')
  await expect.poll(pictures).not.toContain(variant)
  await page.keyboard.up('\\')
  await expect.poll(pictures).toBe(variant)
  await panel(page).getByLabel('What the whole frame should show').focus()
  await page.keyboard.down('\\')
  await page.waitForTimeout(300)
  expect(await pictures()).toBe(variant)
  await page.keyboard.up('\\')
  await page.getByRole('button', { name: 'Keep', exact: true }).click()
  // Kept: the picture is the larger one, the sides are back to 0 with new limits (1152 / 2 = 576 > 448: 576).
  await expect(panel(page).locator('[data-outpaint-size]')).toHaveText('1344 × 1152')
  await expect(field(page, 'Right')).toHaveValue('0')
  await expect(panel(page)).toContainText('up to 576 px a side')

  // 12, 17. Strength and Variants are kept across a reload; the sides are not.
  await page.reload()
  await page.getByRole('button', { name: 'Outpaint', exact: true }).first().click()
  await expect(field(page, 'Left')).toHaveValue('0')
})
