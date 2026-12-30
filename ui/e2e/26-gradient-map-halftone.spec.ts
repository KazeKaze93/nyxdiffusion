import { expect, test, type Page } from '@playwright/test'

import { current, open, settled, sheets } from './helpers'

// a gradient map in Adjust's Colour and a halftone in its Texture.
// Both are drawn by the app's server only; the engine would refuse them, so a preview and a Keep
// that come back show the server drew them.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const SECTIONS = ['Tone', 'Colour', 'Detail', 'Lighting', 'Texture']

/** Only one of Adjust's sections open, so its sliders' names are its own. */
async function only(page: Page, name: string) {
  for (const section of SECTIONS) {
    const button = panel(page).getByRole('button', { name: section, exact: true })
    const open = (await button.getAttribute('aria-expanded')) === 'true'
    if (open !== (section === name)) await button.click()
    await expect(button).toHaveAttribute('aria-expanded', String(section === name))
  }
}

test('Gradient map and halftone: presets, reverse, a colour changed, ink and shape, and kept', async ({ page, request }) => {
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
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Adjust', exact: true }).click()
  const undo = page.locator('header').getByRole('button', { name: 'Undo', exact: true })
  const previews: number[] = []
  page.on('response', (got) => {
    if (got.url().includes('/nyxdiffusion/adjust/preview')) previews.push(got.status())
  })

  // The gradient map: black to white at amount 0, nothing changed yet.
  await only(page, 'Colour')
  const amount = panel(page).getByRole('slider', { name: 'Amount', exact: true }).last()
  await expect(amount).toHaveAttribute('aria-valuenow', '0')
  const first = panel(page).getByLabel('Colour 1 of the gradient')
  await expect(first).toHaveValue('#000000')
  await expect(panel(page).getByLabel('Colour 3 of the gradient')).toHaveCount(0)
  await expect(panel(page).getByRole('button', { name: 'Black and white' })).toHaveAttribute('aria-pressed', 'true')

  // A preset comes in at full and shows its colours, one swatch each.
  const sepia = panel(page).getByRole('button', { name: 'Sepia' })
  await sepia.click()
  await expect(sepia).toHaveAttribute('aria-pressed', 'true')
  await expect(amount).toHaveAttribute('aria-valuenow', '100')
  await expect(first).toHaveValue('#1e130a')
  await expect(panel(page).getByLabel('Colour 3 of the gradient')).toHaveValue('#f5e6c8')
  await expect(page.getByTestId('gradient-bar')).toHaveAttribute('style', /rgb\(30, 19, 10\) 0%/)

  // Lowered, a preset picked again keeps the amount.
  await amount.focus()
  await page.keyboard.press('ArrowLeft')
  const lowered = await amount.getAttribute('aria-valuenow')
  expect(Number(lowered)).toBeLessThan(100)
  await panel(page).getByRole('button', { name: 'Cyanotype' }).click()
  await expect(amount).toHaveAttribute('aria-valuenow', lowered!)
  await undo.click()
  await expect(sepia).toHaveAttribute('aria-pressed', 'true')
  await undo.click()
  await expect(amount).toHaveAttribute('aria-valuenow', '100')

  // Reverse turns it round; Undo takes that back as one step.
  await panel(page).getByRole('button', { name: 'Reverse' }).click()
  await expect(first).toHaveValue('#f5e6c8')
  await expect(panel(page).getByLabel('Colour 2 of the gradient')).toHaveValue('#8a6a45')
  await expect(sepia).toHaveAttribute('aria-pressed', 'false')
  await undo.click()
  await expect(first).toHaveValue('#1e130a')

  // One colour changed by hand: no preset is on any more.
  await first.fill('#FF0000')
  await first.blur()
  await expect(first).toHaveValue('#ff0000')
  await expect(sepia).toHaveAttribute('aria-pressed', 'false')
  await undo.click()
  await expect(first).toHaveValue('#1e130a')
  await first.fill('#ff0000')
  await first.blur()

  // The halftone: in Texture, after the line art, above the aberration and the grain.
  await only(page, 'Texture')
  const halftone = panel(page).getByRole('slider', { name: 'Amount', exact: true }).nth(1)
  await expect(halftone).toHaveAttribute('aria-valuenow', '0')
  await expect(panel(page).getByRole('slider', { name: 'Cell size', exact: true })).toHaveAttribute('aria-valuenow', '8')
  await expect(panel(page).getByRole('slider', { name: 'Angle' })).toHaveAttribute('aria-valuenow', '45')
  const ink = panel(page).getByRole('radiogroup', { name: 'Ink of the halftone' })
  const shape = panel(page).getByRole('radiogroup', { name: 'Shape of the halftone' })
  await expect(ink.getByRole('radio', { name: 'Black ink' })).toHaveAttribute('aria-checked', 'true')
  await expect(shape.getByRole('radio', { name: 'Dots' })).toHaveAttribute('aria-checked', 'true')
  await halftone.focus()
  await page.keyboard.press('End')
  await expect(halftone).toHaveAttribute('aria-valuenow', '100')
  await ink.getByRole('radio', { name: 'Print colours' }).click()
  await shape.getByRole('radio', { name: 'Halftone lines' }).click()
  await expect(shape.getByRole('radio', { name: 'Halftone lines' })).toHaveAttribute('aria-checked', 'true')
  const size = panel(page).getByRole('slider', { name: 'Cell size', exact: true })
  await size.focus()
  await page.keyboard.press('End')
  await expect(size).toHaveAttribute('aria-valuenow', '40')
  await undo.click()
  await expect(size).toHaveAttribute('aria-valuenow', '8')
  await size.focus()
  await page.keyboard.press('Home')
  await expect(size).toHaveAttribute('aria-valuenow', '2')

  // The server drew every preview it was asked for.
  await expect.poll(() => previews.length).toBeGreaterThan(0)
  expect(previews.every((status) => status === 200)).toBe(true)

  // Kept: what the server is sent, and a new version.
  const kept = page.waitForRequest((sent) => sent.url().endsWith('/nyxdiffusion/adjust/keep'))
  const keptAnswer = page.waitForResponse((sent) => sent.url().endsWith('/nyxdiffusion/adjust/keep'))
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  const sent = (await kept).postDataJSON()
  const map = sent.stack.steps.find((entry: { op: string }) => entry.op === 'gradient_map')
  expect(map).toEqual({ op: 'gradient_map', amount: 100, stops: [[0, '#ff0000'], [55, '#8a6a45'], [100, '#f5e6c8']] })
  const screen = sent.stack.steps.find((entry: { op: string }) => entry.op === 'halftone')
  expect(screen).toEqual({ op: 'halftone', amount: 100, mode: 'colour', shape: 'line', size: 2 })
  // In their slots: the gradient map before the halftone.
  const ops = sent.stack.steps.map((entry: { op: string }) => entry.op)
  expect(ops.indexOf('gradient_map')).toBeLessThan(ops.indexOf('halftone'))
  expect((await keptAnswer).status()).toBe(200)
  await expect(page.getByText('Kept.', { exact: true })).toBeVisible()
})
